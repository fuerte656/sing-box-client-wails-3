import { Injector, Service, effect, inject } from '@angular/core';
import { Events } from '@wailsio/runtime';
import { TrayBackend, TrayItem } from './host/backend';
import { ServiceStatus, SingBoxService } from './sing-box.service';
import { ClashApiService } from './clash-api.service';
import { Profile, ProfileService } from './profile.service';
import { WindowService } from './window.service';

/** The tray icon for each state; the backend has the images (internal/services/trayicons). */
type TrayIcon = 'running' | 'stopped' | 'busy';

/** A menu entry as the backend takes it (TrayItem without the Go defaults). */
interface MenuItem {
  id?: string;
  text?: string;
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean | null;
}

const SEPARATOR: MenuItem = { separator: true };

/**
 * System tray icon and menu. The icon reflects the service status; the menu offers
 * show/hide, start/stop/restart, profile switching, Clash mode, system proxy and quit.
 * The backend (TrayService) draws them and sends the clicks back as events.
 */
@Service()
export class TrayService {
  private readonly singBoxService: SingBoxService = inject(SingBoxService);
  private readonly clashApiService: ClashApiService = inject(ClashApiService);
  private readonly profileService: ProfileService = inject(ProfileService);
  private readonly windowService: WindowService = inject(WindowService);
  private readonly injector: Injector = inject(Injector);
  private onQuit: () => Promise<void> = async () => undefined;
  private started: boolean = false;

  async start(onQuit: () => Promise<void>): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.onQuit = onQuit;
    Events.On('tray:item', (event) => void this.onItem(event.data));
    Events.On('tray:activate', () => void this.windowService.toggle());
    // Rebuilds the tray whenever anything shown in it changes.
    effect(() => void this.render(this.buildMenu(), this.icon()), { injector: this.injector });
  }

  private icon(): TrayIcon {
    switch (this.singBoxService.status()) {
      case 'started':
        return 'running';
      case 'stopped':
        return 'stopped';
      default:
        return 'busy';
    }
  }

  private buildMenu(): MenuItem[] {
    const status: ServiceStatus = this.singBoxService.status();
    const running: boolean = status === 'started';
    const selected: Profile | null = this.profileService.selected();
    const statusText: string = {
      started: 'Running',
      starting: 'Starting…',
      stopping: 'Stopping…',
      stopped: 'Stopped',
    }[status];

    const items: MenuItem[] = [
      { id: 'window', text: this.windowService.visible() ? 'Hide window' : 'Show window' },
      SEPARATOR,
      { id: 'status', text: selected ? `${statusText} · ${selected.name}` : statusText, disabled: true },
      running
        ? { id: 'stop', text: 'Stop' }
        : { id: 'start', text: 'Start', disabled: status !== 'stopped' || !selected },
    ];
    if (running) items.push({ id: 'restart', text: 'Restart' });

    const profiles: Profile[] = this.profileService.profiles();
    if (profiles.length > 1) {
      items.push(SEPARATOR, { id: 'profiles', text: 'Profiles', disabled: true });
      for (const profile of profiles) {
        items.push({
          id: `profile:${profile.id}`,
          text: profile.name,
          checked: profile.id === selected?.id,
          disabled: status === 'starting' || status === 'stopping',
        });
      }
    }

    if (running && this.clashApiService.modeList().length > 1) {
      items.push(SEPARATOR, { id: 'modes', text: 'Mode', disabled: true });
      for (const mode of this.clashApiService.modeList()) {
        items.push({ id: `mode:${mode}`, text: mode, checked: mode === this.clashApiService.mode() });
      }
    }

    if (running && this.singBoxService.systemProxy().available) {
      items.push(SEPARATOR, {
        id: 'systemProxy',
        text: 'System HTTP proxy',
        checked: this.singBoxService.systemProxy().enabled,
      });
    }

    items.push(SEPARATOR, { id: 'quit', text: 'Quit' });
    return items;
  }

  private async render(menuItems: MenuItem[], icon: TrayIcon): Promise<void> {
    try {
      await TrayBackend.SetStatus(icon);
      await TrayBackend.SetMenu(
        menuItems.map((item) => ({ id: '', text: '', ...item, checked: item.checked ?? null }) as TrayItem),
      );
    } catch (e) {
      console.warn('tray unavailable', e);
    }
  }

  private async onItem(id: string): Promise<void> {
    if (id.startsWith('profile:')) {
      await this.switchProfile(Number(id.slice('profile:'.length)));
      return;
    }
    if (id.startsWith('mode:')) {
      await this.clashApiService.setMode(id.slice('mode:'.length)).catch((e) => console.warn('mode switch failed', e));
      return;
    }
    switch (id) {
      case 'window':
        await this.windowService.toggle();
        break;
      case 'start':
        await this.singBoxService.start();
        break;
      case 'stop':
        await this.singBoxService.stop();
        break;
      case 'restart':
        await this.singBoxService.restart();
        break;
      case 'systemProxy':
        await this.singBoxService.setSystemProxyEnabled(!this.singBoxService.systemProxy().enabled);
        break;
      case 'quit':
        await this.onQuit();
        break;
    }
  }

  private async switchProfile(id: number): Promise<void> {
    if (id === this.profileService.selectedId()) return;
    await this.profileService.select(id);
    // Same as the dashboard: a running service switches to the new profile right away.
    if (this.singBoxService.status() === 'started') await this.singBoxService.restart();
  }
}
