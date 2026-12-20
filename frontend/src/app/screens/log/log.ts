import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import { Component, WritableSignal, Signal, afterRenderEffect, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FieldTree, FormField, form } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { clipboard } from '../../core/host/clipboard';
import { showSaveDialog } from '../../core/host/file-dialogs';
import { DaemonService } from '../../core/daemon/daemon.service';
import { DeprecatedWarning } from '../../core/daemon/models';
import { PlatformService } from '../../core/platform/platform.service';
import { SingBoxService } from '../../core/sing-box.service';
import { LOG_LEVELS, LogEntry, LogLevel, LogService, formatLogTime } from '../../core/log.service';
import { NativeService } from '../../core/native.service';
import { Dialogs } from '../../shared/dialogs';

interface LogViewState {
  level: WritableSignal<LogLevel>;
  /**
   * The search query's model. The form wrapping it is created per component instance because
   * form() needs an injection context; the model survives navigation like the rest of the state.
   */
  query: WritableSignal<{ query: string }>;
}

const viewState: LogViewState = {
  level: signal<LogLevel>('trace'),
  query: signal<{ query: string }>({ query: '' }),
};

@Component({
  selector: 'app-log',
  imports: [
    FormField,
    ScrollingModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatMenuModule,
    MatSelectModule,
    MatTooltipModule,
  ],
  templateUrl: './log.html',
  styleUrl: './log.scss',
})
export class Log {
  private readonly logService: LogService = inject(LogService);
  private readonly nativeService: NativeService = inject(NativeService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  readonly singBoxService: SingBoxService = inject(SingBoxService);

  readonly levels: LogLevel[] = LOG_LEVELS;
  readonly level: WritableSignal<LogLevel> = viewState.level;
  readonly queryForm: FieldTree<{ query: string }> = form(viewState.query);
  readonly query: Signal<string> = computed(() => this.queryForm.query().value());
  /** While paused the view keeps showing a frozen snapshot. */
  readonly paused: WritableSignal<boolean> = signal(false);
  private readonly snapshot: WritableSignal<LogEntry[]> = signal<LogEntry[]>([]);
  readonly followTail: WritableSignal<boolean> = signal(true);

  private readonly viewport: Signal<CdkVirtualScrollViewport | undefined> = viewChild(CdkVirtualScrollViewport);
  /** Line height in px (log.scss .line), for the virtual scroll viewport. */
  readonly lineHeight: number = 56;
  readonly formatTime: (time: number) => string = formatLogTime;
  readonly trackById: (_: number, e: LogEntry) => number = (_: number, e: LogEntry) => e.id;

  readonly visible: Signal<LogEntry[]> = computed(() => {
    const source: LogEntry[] = this.paused() ? this.snapshot() : this.logService.entries();
    const minLevel: number = LOG_LEVELS.indexOf(this.level());
    const query: string = this.query().trim().toLowerCase();
    return source.filter(
      (e) => LOG_LEVELS.indexOf(e.level) >= minLevel && (!query || e.message.toLowerCase().includes(query)),
    );
  });

  readonly daemonService: DaemonService = inject(DaemonService);
  private readonly platformService: PlatformService = inject(PlatformService);

  /** Deprecation warnings for the running configuration (fields sing-box plans to change). */
  readonly deprecations: WritableSignal<DeprecatedWarning[]> = signal<DeprecatedWarning[]>([]);
  readonly deprecationsOpen: WritableSignal<boolean> = signal(false);

  constructor() {
    afterRenderEffect(() => {
      this.visible();
      if (this.followTail()) this.toBottom();
    });
    effect(() => {
      // Refetch when the service (re)connects; profiles without the API service answer nothing.
      if (!this.daemonService.connected()) {
        this.deprecations.set([]);
        return;
      }
      void this.daemonService
        .deprecatedWarnings()
        .then((result) => this.deprecations.set(result.warnings ?? []))
        .catch(() => this.deprecations.set([]));
    });
  }

  /** Refetches the deprecation warnings of the running configuration. */
  async refreshDeprecations(): Promise<void> {
    try {
      const result = await this.daemonService.deprecatedWarnings();
      this.deprecations.set(result.warnings ?? []);
      if (!result.warnings?.length) this.dialogs.toast('No deprecated fields in the running configuration');
    } catch (e) {
      await this.dialogs.error('Cannot check for deprecated fields', e);
    }
  }

  openMigrationLink(url: string): void {
    void this.platformService.openUrl(url);
  }

  onScroll(): void {
    const viewport: CdkVirtualScrollViewport | undefined = this.viewport();
    if (viewport) this.followTail.set(viewport.measureScrollOffset('bottom') < 24);
  }

  /**
   * A selection over several entries copies one line per entry ("date level message"); the
   * browser would put each column on a line of its own. A selection inside one column is left as is.
   */
  onCopy(event: ClipboardEvent): void {
    const selection: Selection | null = window.getSelection();
    if (!selection || selection.isCollapsed || !event.clipboardData) return;
    const column: (node: Node | null) => Element | null | undefined = (node: Node | null) =>
      (node instanceof Element ? node : node?.parentElement)?.closest('.time, .lvl, .msg');
    if (column(selection.anchorNode) === column(selection.focusNode)) return;
    const host: HTMLElement | undefined = this.viewport()?.elementRef.nativeElement;
    const lines: Element[] = [...(host?.querySelectorAll('.line') ?? [])].filter((line) => selection.containsNode(line, true));
    if (!lines.length) return;
    const text: string = lines
      .map((line) => [...line.children].map((part) => part.textContent?.trim() ?? '').join(' '))
      .join('\n');
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  }

  scrollToBottom(): void {
    this.followTail.set(true);
    this.toBottom();
  }

  /** On the next frame: the viewport resizes its scroll area for new entries only after rendering. */
  private toBottom(): void {
    requestAnimationFrame(() => this.viewport()?.scrollTo({ bottom: 0 }));
  }

  togglePause(): void {
    if (!this.paused()) this.snapshot.set(this.logService.entries());
    this.paused.update((p) => !p);
  }

  clear(): void {
    this.logService.clear();
    this.snapshot.set([]);
  }

  async copy(): Promise<void> {
    const text: string = this.asText();
    if (!text) {
      this.dialogs.toast('No logs to copy');
      return;
    }
    await clipboard.writeText(text);
    this.dialogs.toast('Logs copied to clipboard');
  }

  async save(): Promise<void> {
    const text: string = this.asText();
    if (!text) {
      this.dialogs.toast('No logs to save');
      return;
    }
    const target: string = await showSaveDialog('Save logs', {
      defaultPath: `sing-box-${new Date().toISOString().replace(/[:.]/g, '-')}.log`,
      filters: [{ name: 'Log', extensions: ['log', 'txt'] }],
    });
    if (!target) return;
    try {
      await this.nativeService.writeText(target.replace(/\\/g, '/'), text);
      this.dialogs.toast('Logs saved');
    } catch (e) {
      await this.dialogs.error('Failed to save logs', e);
    }
  }

  private asText(): string {
    return this.visible()
      .map((e) => `${formatLogTime(e.time)} ${e.level.toUpperCase()} ${e.message}`)
      .join('\n');
  }
}
