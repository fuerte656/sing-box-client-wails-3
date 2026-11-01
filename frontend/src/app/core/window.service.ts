import { Service, WritableSignal, inject, signal } from '@angular/core';
import { Screens, Window } from '@wailsio/runtime';
import { SettingsService, WindowBounds } from './settings.service';

/** Windows parks minimized/hidden windows near ±32000; such coordinates must never be restored. */
const PARKED_COORDINATE: number = 30000;
/** How much of the window must lie on a screen to count as visible there. */
const VISIBLE_STRIP: number = 80;

/**
 * Main window visibility and geometry. Bounds are kept in settings.json, and only while the
 * window is really on screen, so a window hidden in the tray never comes back off screen.
 */
@Service()
export class WindowService {
  private readonly settingsService: SettingsService = inject(SettingsService);

  readonly visible: WritableSignal<boolean> = signal(false);

  /** First show at start-up: restores the saved bounds when they are still on a display. */
  async restore(): Promise<void> {
    const bounds: WindowBounds | null = this.settingsService.get('windowBounds');
    if (bounds && (await this.onScreen(bounds.x, bounds.y, bounds.width, bounds.height))) {
      await Window.SetSize(bounds.width, bounds.height);
      await Window.SetPosition(bounds.x, bounds.y);
    } else {
      await Window.Center();
    }
    await this.show();
    if (bounds?.maximized) await Window.Maximise();
  }

  async show(): Promise<void> {
    await Window.Show();
    if (await Window.IsMinimised()) await Window.UnMinimise();
    await this.ensureOnScreen();
    await Window.Focus();
    this.visible.set(true);
  }

  async hide(): Promise<void> {
    await this.saveBounds();
    await Window.Hide();
    this.visible.set(false);
  }

  toggle(): Promise<void> {
    return this.visible() ? this.hide() : this.show();
  }

  /** Whether the window is minimized (it may still count as visible). */
  isMinimized(): Promise<boolean> {
    return Window.IsMinimised();
  }

  /** Records the current geometry, but only while the window is really on screen. */
  async saveBounds(): Promise<void> {
    if (!this.visible() || (await Window.IsMinimised())) return;
    const maximized: boolean = await Window.IsMaximised();
    const previous: WindowBounds | null = this.settingsService.get('windowBounds');
    let bounds: WindowBounds;
    if (maximized && previous) {
      // Keep the restored size so un-maximizing after a restart goes back to it.
      bounds = { ...previous, maximized: true };
    } else {
      const { x, y }: { x: number; y: number } = await Window.Position();
      const { width, height }: { width: number; height: number } = await Window.Size();
      if (!(await this.onScreen(x, y, width, height))) return;
      bounds = { x, y, width, height, maximized };
    }
    await this.settingsService.set('windowBounds', bounds);
  }

  private async ensureOnScreen(): Promise<void> {
    const { x, y }: { x: number; y: number } = await Window.Position();
    const { width, height }: { width: number; height: number } = await Window.Size();
    if (!(await this.onScreen(x, y, width, height))) {
      await Window.Center();
    }
  }

  /** True when a strip of the window's top lies on one of the screens (so it can be dragged). */
  private async onScreen(x: number, y: number, width: number, height: number): Promise<boolean> {
    if (Math.abs(x) >= PARKED_COORDINATE || Math.abs(y) >= PARKED_COORDINATE || width < 100 || height < 100) {
      return false;
    }
    const screens: Screens.Screen[] = await Screens.GetAll().catch((): Screens.Screen[] => []);
    if (!screens.length) return true;
    return screens.some(({ WorkArea: area }) => {
      const overlap: number = Math.min(x + width, area.X + area.Width) - Math.max(x, area.X);
      return overlap >= VISIBLE_STRIP && y >= area.Y - 8 && y < area.Y + area.Height - VISIBLE_STRIP / 2;
    });
  }
}
