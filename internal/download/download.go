// Package download fetches URLs for the core installer and remote profiles.
package download

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

// Timeout bounds a whole download, like curl --max-time in the Neutralino client.
const Timeout = 5 * time.Minute

// Bytes downloads url into memory.
func Bytes(ctx context.Context, url string, userAgent string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	body, err := get(ctx, url, userAgent)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	return io.ReadAll(body)
}

// ToFile downloads url into path, replacing it only once the download is complete.
func ToFile(ctx context.Context, url string, path string, userAgent string) error {
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	body, err := get(ctx, url, userAgent)
	if err != nil {
		return err
	}
	defer body.Close()
	tmp := path + ".download"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(f, body)
	closeErr := f.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(tmp)
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	}
	return os.Rename(tmp, path)
}

func get(ctx context.Context, url string, userAgent string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	if userAgent != "" {
		req.Header.Set("User-Agent", userAgent)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("download failed: %s", resp.Status)
	}
	return resp.Body, nil
}
