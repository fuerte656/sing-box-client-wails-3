import { Service } from '@angular/core';
import { SystemBackend } from '../host/backend';
import { hostInfo } from '../host/host-info';

export type PlatformId = 'windows' | 'linux' | 'macos';

/**
 * Outcome of {@link PlatformService.acquireTunPrivileges}:
 * - `granted`: sing-box can now open a TUN interface; start it again.
 * - `relaunch`: an elevated copy of the app is starting; the current one should quit.
 */
export type TunPrivilegeResult = 'granted' | 'relaunch';

/**
 * What differs between operating systems, as far as the UI is concerned. The Go backend does the
 * work (internal/desktop); this keeps the few pure helpers the UI needs synchronously.
 */
@Service()
export class PlatformService {
  readonly id: PlatformId = hostInfo().os === 'darwin' ? 'macos' : hostInfo().os === 'linux' ? 'linux' : 'windows';
  /** File name of the core executable inside the data folder. */
  readonly binaryName: string = hostInfo().binaryName;
  /** Label of the button that calls {@link acquireTunPrivileges}. */
  readonly tunPrivilegeAction: string = hostInfo().tunPrivilegeAction;
  /** Explains why a TUN profile cannot start yet and what the action does. */
  readonly tunPrivilegeHint: string = hostInfo().tunPrivilegeHint;

  /** Converts a forward-slash path to the native form, for display and copying. */
  nativePath(path: string): string {
    return this.id === 'windows' ? path.replace(/\//g, '\\') : path;
  }

  /** Quotes an argument for the platform shell (commands run in a terminal, e.g. SSH). */
  quote(arg: string): string {
    return this.id === 'windows' ? `"${arg.replace(/"/g, '\\"')}"` : `'${arg.replace(/'/g, `'\\''`)}'`;
  }

  /** Desktop notification. */
  showNotification(title: string, body: string): Promise<void> {
    return SystemBackend.Notify(title, body);
  }

  /** Opens the file manager at a file's folder, with the file selected where the OS supports it. */
  revealFile(path: string): Promise<void> {
    return SystemBackend.RevealFile(path);
  }

  /** Opens a folder in the file manager. */
  openFolder(path: string): Promise<void> {
    return SystemBackend.OpenFolder(path);
  }

  /** Opens an http(s) URL in the default browser. */
  async openUrl(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url)) throw new Error(`Not a web address: ${url}`);
    await SystemBackend.OpenURL(url);
  }

  /** Runs an interactive command (e.g. SSH, already quoted with {@link quote}) in a new terminal window. */
  openTerminal(command: string, title: string): Promise<void> {
    return SystemBackend.OpenTerminal(command, title);
  }

  /** Whether sing-box can open a TUN interface with the current privileges. */
  hasTunPrivileges(): Promise<boolean> {
    return SystemBackend.HasTunPrivileges();
  }

  /** Obtains the privileges a TUN inbound needs; asks the user via the OS prompt. */
  async acquireTunPrivileges(): Promise<TunPrivilegeResult> {
    return (await SystemBackend.AcquireTunPrivileges()) as TunPrivilegeResult;
  }

  /**
   * Name and version of the webview engine where the OS can tell more than the user agent
   * (e.g. "WebKitGTK 2.48.3"); null to rely on the user agent and client hints.
   */
  async webviewEngine(): Promise<string | null> {
    return (await SystemBackend.WebviewEngine()) || null;
  }
}
