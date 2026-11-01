import { Service, inject } from '@angular/core';
import { Events } from '@wailsio/runtime';
import { SingBoxService } from './sing-box.service';
import { CoreBinaryService } from './core-binary.service';
import { TaildropService } from './daemon/taildrop.service';
import { SystemBackend } from './host/backend';
import { NativeService } from './native.service';
import { ProfileService } from './profile.service';
import { SettingsService } from './settings.service';
import { TrayService } from './tray.service';
import { WindowService } from './window.service';

/** A clean quit can take ~12 s when sing-box has to be killed after its graceful stop; past this it is force-quit. */
const QUIT_TIMEOUT: number = 20_000;

/**
 * App start-up, window-close handling and quitting. The backend keeps a single instance, the
 * instance lock and the watchdog; this decides what the window and the service do.
 */
@Service()
export class AppLifecycleService {
  private readonly nativeService: NativeService = inject(NativeService);
  private readonly settingsService: SettingsService = inject(SettingsService);
  private readonly profileService: ProfileService = inject(ProfileService);
  private readonly coreBinaryService: CoreBinaryService = inject(CoreBinaryService);
  private readonly singBoxService: SingBoxService = inject(SingBoxService);
  private readonly trayService: TrayService = inject(TrayService);
  private readonly windowService: WindowService = inject(WindowService);
  private readonly taildropService: TaildropService = inject(TaildropService);
  private quitting: boolean = false;

  async initialize(): Promise<void> {
    if (!this.nativeService.available) return;
    // The window starts hidden (main.go) so "start minimized" does not flash it.
    try {
      await this.settingsService.load();
      await this.profileService.load();
      await this.coreBinaryService.refresh();

      Events.On('window:close', () => void this.onWindowClose());
      // Launching the app again shows this copy (the second one exits right away).
      Events.On('app:second-instance', () => void this.windowService.show());
      await this.trayService.start(() => this.quit('tray Quit'));
      this.taildropService.start();

      if (this.settingsService.get('autoStart') && this.coreBinaryService.version() && this.profileService.selected()) {
        void this.singBoxService.start();
      }
    } finally {
      if (!(this.settingsService.get('startMinimized') && this.settingsService.get('closeToTray'))) {
        await this.windowService.restore();
      }
    }
  }

  /**
   * Stops sing-box cleanly and exits; force-quits if that hangs or Quit is chosen again.
   * `reason` goes to the events log.
   */
  async quit(reason: string): Promise<void> {
    if (this.quitting) return this.forceQuit(`${reason} while quitting`);
    this.quitting = true;
    setTimeout(() => void this.forceQuit('quit timed out'), QUIT_TIMEOUT);
    await this.windowService.saveBounds().catch(() => undefined);
    await this.singBoxService.stop();
    await this.settingsService.flush();
    await SystemBackend.Quit(reason);
  }

  /** Kills sing-box, then quits without waiting for anything else. */
  private async forceQuit(reason: string): Promise<void> {
    await this.singBoxService.kill();
    await SystemBackend.Quit(`force quit: ${reason}`);
  }

  private async onWindowClose(): Promise<void> {
    if (this.settingsService.get('closeToTray')) {
      await this.windowService.hide();
    } else {
      await this.quit('window closed');
    }
  }
}
