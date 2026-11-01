// Package core runs sing-box as a child process: start, graceful stop (with a forced kill as
// the fallback), and its output and exit reported through callbacks.
package core

import (
	"errors"
	"fmt"
	"io"
	"os/exec"
	"sync"
	"time"

	"github.com/fuerte656/sing-box-client-wails-3/internal/instance"
	"github.com/fuerte656/sing-box-client-wails-3/internal/procs"
)

// Events receives what sing-box does; called from background goroutines.
type Events struct {
	// Output is a chunk of stdout or stderr, as read (not split into lines).
	Output func(chunk string)
	// Exit is the exit code once sing-box has ended, however it ended.
	Exit func(code int)
}

// Supervisor owns at most one sing-box process at a time.
type Supervisor struct {
	events Events

	mu     sync.Mutex
	cmd    *exec.Cmd
	exited chan struct{}
}

func NewSupervisor(events Events) *Supervisor {
	return &Supervisor{events: events}
}

// ErrRunning is returned by Start while a sing-box is still running.
var ErrRunning = errors.New("sing-box is already running")

// Start runs binary with args in workDir and returns its PID.
func (s *Supervisor) Start(binary string, args []string, workDir string) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cmd != nil {
		return 0, ErrRunning
	}
	cmd := exec.Command(binary, args...)
	cmd.Dir = workDir
	cmd.SysProcAttr = procs.CoreAttr()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return 0, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return 0, err
	}
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	s.cmd = cmd
	s.exited = make(chan struct{})
	pid := cmd.Process.Pid
	instance.SetCorePID(pid)

	var pumps sync.WaitGroup
	pumps.Add(2)
	go s.pump(stdout, &pumps)
	go s.pump(stderr, &pumps)
	go func(exited chan struct{}) {
		// Output first, so the exit is reported after the last lines.
		pumps.Wait()
		code := 0
		if err := cmd.Wait(); err != nil {
			var exitErr *exec.ExitError
			if errors.As(err, &exitErr) {
				code = exitErr.ExitCode()
			} else {
				code = -1
			}
		}
		s.mu.Lock()
		if s.cmd == cmd {
			s.cmd = nil
		}
		s.mu.Unlock()
		instance.SetCorePID(0)
		close(exited)
		if s.events.Exit != nil {
			s.events.Exit(code)
		}
	}(s.exited)
	return pid, nil
}

// PID of the running sing-box, or 0.
func (s *Supervisor) PID() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cmd == nil {
		return 0
	}
	return s.cmd.Process.Pid
}

// Stop interrupts sing-box (so it restores the system proxy) and waits up to timeout for it to
// exit, then kills it. It returns whether the graceful stop worked; true when nothing runs.
func (s *Supervisor) Stop(timeout time.Duration) (graceful bool, err error) {
	s.mu.Lock()
	cmd, exited := s.cmd, s.exited
	s.mu.Unlock()
	if cmd == nil {
		return true, nil
	}
	pid := cmd.Process.Pid
	startedAt := time.Now()
	interruptErr := procs.Interrupt(pid)
	if interruptErr == nil {
		select {
		case <-exited:
			instance.LogEvent("app", fmt.Sprintf("stop: sing-box %d stopped in %d ms", pid, time.Since(startedAt).Milliseconds()))
			return true, nil
		case <-time.After(timeout):
		}
	}
	instance.LogEvent("app", fmt.Sprintf("stop: sing-box %d did not stop gracefully (%v), killing it", pid, interruptErr))
	_ = cmd.Process.Kill()
	select {
	case <-exited:
		return false, nil
	case <-time.After(5 * time.Second):
		return false, fmt.Errorf("sing-box %d did not exit after being killed", pid)
	}
}

// Kill ends sing-box at once, without waiting; the last resort when quitting hangs.
func (s *Supervisor) Kill() {
	s.mu.Lock()
	cmd := s.cmd
	s.mu.Unlock()
	if cmd != nil {
		_ = cmd.Process.Kill()
	}
}

func (s *Supervisor) pump(r io.Reader, done *sync.WaitGroup) {
	defer done.Done()
	buf := make([]byte, 32*1024)
	for {
		n, err := r.Read(buf)
		if n > 0 && s.events.Output != nil {
			s.events.Output(string(buf[:n]))
		}
		if err != nil {
			return
		}
	}
}
