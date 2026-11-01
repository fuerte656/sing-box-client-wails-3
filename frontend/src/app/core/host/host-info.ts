import { HostInfo, SystemBackend } from './backend';

let info: HostInfo | null = null;

/** Loads the backend's description of the app; main.ts awaits it before bootstrapping. */
export async function loadHostInfo(): Promise<void> {
  try {
    info = await SystemBackend.Info();
  } catch (e) {
    // Outside Wails (ng serve in a browser) there is no backend; the UI then shows no native data.
    console.warn('backend unavailable', e);
  }
}

/** Whether the app runs inside Wails with its Go backend. */
export function hasBackend(): boolean {
  return info !== null;
}

/** The running app's OS, PID and versions; placeholders outside Wails. */
export function hostInfo(): HostInfo {
  return (
    info ?? {
      os: 'windows',
      arch: '',
      tunPrivilegeAction: '',
      tunPrivilegeHint: '',
      pid: 0,
      appVersion: 'dev',
      wailsVersion: '',
      binaryName: 'sing-box',
    }
  );
}
