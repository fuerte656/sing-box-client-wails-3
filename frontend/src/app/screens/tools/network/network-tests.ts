import { Location } from '@angular/common';
import { Component, computed, inject, signal, DestroyRef, Signal, WritableSignal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormField, form } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { DaemonService } from '../../../core/daemon/daemon.service';
import { NetworkQualityTestProgress, STUNTestProgress } from '../../../core/daemon/models';
import { parseConfig } from '../../../core/json';
import { ProfileService } from '../../../core/profile.service';
import { Dialogs } from '../../../shared/dialogs';

interface OutboundOption {
  tag: string;
  type: string;
}

/** The two test panels' inputs, as one signal-form model. */
interface TestModel {
  configUrl: string;
  maxRuntime: number;
  serial: boolean;
  http3: boolean;
  stunServer: string;
}

const QUALITY_PHASES: string[] = ['Waiting', 'Measuring download', 'Measuring upload', 'Done'];
const STUN_PHASES: string[] = ['Binding request', 'NAT mapping', 'NAT filtering', 'Done'];
const NAT_LABELS: string[] = ['Unknown', 'Unknown', 'Endpoint independent', 'Address dependent', 'Address and port dependent'];
const DEFAULT_STUN_SERVER: string = 'stun.voipgate.com:3478';

/**
 * Network quality (download/upload capacity and latency, à la the Apple Mensura test) and STUN
 * (external address, NAT mapping/filtering) tests, run by the core through a chosen outbound.
 */
@Component({
  selector: 'app-network-tests',
  imports: [
    FormField,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    MatSlideToggleModule,
    MatTooltipModule,
  ],
  template: `
    <div class="page">
      <header class="page-header">
        <button mat-icon-button (click)="back()" matTooltip="Back"><mat-icon>arrow_back</mat-icon></button>
        <h1>Network Tests</h1>
      </header>

      <div class="content">
        <mat-form-field appearance="outline" subscriptSizing="dynamic" class="outbound">
          <mat-label>Outbound</mat-label>
          <mat-select [value]="outboundTag()" (valueChange)="outboundTag.set($event)">
            <mat-option value="">Default (first outbound)</mat-option>
            @for (o of outbounds(); track o.tag) {
              <mat-option [value]="o.tag">{{ o.tag }} ({{ o.type }})</mat-option>
            }
          </mat-select>
        </mat-form-field>

        <h2 class="section-title">Quality test</h2>
        <div class="group">
          <div class="row">
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow">
              <mat-label>Config URL</mat-label>
              <input matInput [formField]="testForm.configUrl"
                placeholder="https://mensura.cdn-apple.com/api/v1/gm/config" />
            </mat-form-field>
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="runtime">
              <mat-label>Max runtime (s)</mat-label>
              <input matInput type="number" [formField]="testForm.maxRuntime" />
            </mat-form-field>
          </div>
          <div class="row">
            <mat-slide-toggle [formField]="testForm.serial">Serial tests</mat-slide-toggle>
            <mat-slide-toggle [formField]="testForm.http3">Allow HTTP/3</mat-slide-toggle>
            <span class="spacer"></span>
            @if (qualityRunning()) {
              <button mat-stroked-button (click)="stopQuality()">
                <mat-icon>stop</mat-icon>Stop
              </button>
            } @else {
              <button mat-flat-button (click)="runQuality()" [disabled]="!daemonService.connected()">
                <mat-icon>speed</mat-icon>Run
              </button>
            }
          </div>

          @if (qualityRunning()) {
            <mat-progress-bar mode="indeterminate"></mat-progress-bar>
            <div class="status muted">{{ qualityPhaseText() }}</div>
          }
          @if (quality()) {
            <div class="stats">
              <div class="stat">
                <span class="stat-label">Idle latency</span>
                <span class="stat-value">{{ quality()!.idleLatencyMs ?? '—' }} ms</span>
              </div>
              <div class="stat">
                <span class="stat-label">Download</span>
                <span class="stat-value">{{ formatCapacity(quality()!.downloadCapacity) }}</span>
                <span class="stat-sub">{{ accuracyLabel(quality()!.downloadCapacityAccuracy) }}</span>
              </div>
              <div class="stat">
                <span class="stat-label">Upload</span>
                <span class="stat-value">{{ formatCapacity(quality()!.uploadCapacity) }}</span>
                <span class="stat-sub">{{ accuracyLabel(quality()!.uploadCapacityAccuracy) }}</span>
              </div>
              <div class="stat">
                <span class="stat-label">Round trips</span>
                <span class="stat-value">↓{{ quality()!.downloadRPM ?? '—' }} ↑{{ quality()!.uploadRPM ?? '—' }} /min</span>
              </div>
            </div>
          }
          @if (quality()?.error) {
            <div class="error">{{ quality()!.error }}</div>
          }
        </div>

        <h2 class="section-title">STUN test</h2>
        <div class="group">
          <div class="row">
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow">
              <mat-label>STUN server</mat-label>
              <input matInput [formField]="testForm.stunServer" [placeholder]="defaultStunServer" />
            </mat-form-field>
            @if (stunRunning()) {
              <button mat-stroked-button (click)="stopStun()">
                <mat-icon>stop</mat-icon>Stop
              </button>
            } @else {
              <button mat-flat-button (click)="runStun()" [disabled]="!daemonService.connected()">
                <mat-icon>wifi_tethering</mat-icon>Run
              </button>
            }
          </div>

          @if (stunRunning()) {
            <mat-progress-bar mode="indeterminate"></mat-progress-bar>
            <div class="status muted">{{ stunPhaseText() }}</div>
          }
          @if (stun()) {
            <div class="stats">
              <div class="stat">
                <span class="stat-label">External address</span>
                <span class="stat-value mono">{{ stun()!.externalAddr || '—' }}</span>
              </div>
              <div class="stat">
                <span class="stat-label">Latency</span>
                <span class="stat-value">{{ stun()!.latencyMs ?? '—' }} ms</span>
              </div>
              <div class="stat">
                <span class="stat-label">NAT mapping</span>
                <span class="stat-value">{{ natLabel(stun()!.natMapping) }}</span>
              </div>
              <div class="stat">
                <span class="stat-label">NAT filtering</span>
                <span class="stat-value">{{ natLabel(stun()!.natFiltering) }}</span>
              </div>
            </div>
            @if (stun()!.natTypeSupported === false) {
              <div class="status muted">The server does not support NAT behavior detection.</div>
            }
          }
          @if (stun()?.error) {
            <div class="error">{{ stun()!.error }}</div>
          }
        </div>
      </div>
    </div>
  `,
  styles: `
    :host { display: contents; }
    .page { overflow-y: auto; }
    .content {
      width: 100%;
      max-width: 720px;
      margin: 0 auto;
    }
    .outbound { width: 100%; }
    .group {
      border-radius: 16px;
      background: var(--mat-sys-surface-container);
      padding: 8px 16px 16px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
      .grow { flex: 1; min-width: 260px; }
      .runtime { width: 140px; }
      .spacer { flex: 1; }
    }
    .status { font-size: 13px; }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 12px;
      padding-top: 8px;
    }
    .stat {
      display: flex;
      flex-direction: column;
      gap: 2px;
      .stat-label { font-size: 12px; color: var(--mat-sys-on-surface-variant); }
      .stat-value { font: var(--mat-sys-title-medium); }
      .stat-sub { font-size: 12px; color: var(--mat-sys-on-surface-variant); }
    }
    .error {
      color: var(--mat-sys-error);
      font-size: 13px;
      white-space: pre-wrap;
    }
  `,
})
export class NetworkTests {
  readonly daemonService: DaemonService = inject(DaemonService);
  private readonly profileService: ProfileService = inject(ProfileService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  private readonly location: Location = inject(Location);
  private readonly destroyRef: DestroyRef = inject(DestroyRef);

  readonly defaultStunServer: string = DEFAULT_STUN_SERVER;

  readonly outboundTag: WritableSignal<string> = signal('');
  private readonly testModel = signal<TestModel>({ configUrl: '', maxRuntime: 20, serial: false, http3: false, stunServer: '' });
  readonly testForm = form(this.testModel);
  readonly configUrl: Signal<string> = computed(() => this.testModel().configUrl);
  readonly maxRuntime: Signal<number> = computed(() => this.testModel().maxRuntime);
  readonly serial: Signal<boolean> = computed(() => this.testModel().serial);
  readonly http3: Signal<boolean> = computed(() => this.testModel().http3);
  readonly stunServer: Signal<string> = computed(() => this.testModel().stunServer);

  readonly outbounds: WritableSignal<OutboundOption[]> = signal<OutboundOption[]>([]);

  readonly qualityRunning: WritableSignal<boolean> = signal(false);
  readonly quality: WritableSignal<NetworkQualityTestProgress | null> = signal(null);
  private qualityAbort: AbortController | null = null;

  readonly stunRunning: WritableSignal<boolean> = signal(false);
  readonly stun: WritableSignal<STUNTestProgress | null> = signal(null);
  private stunAbort: AbortController | null = null;

  readonly qualityPhaseText: Signal<string> = computed(() => {
    const p: NetworkQualityTestProgress | null = this.quality();
    const phase: number = p?.phase ?? 0;
    const elapsed: string = p?.elapsedMs ? ` (${Math.round(p.elapsedMs / 1000)}s)` : '';
    return `${QUALITY_PHASES[Math.min(phase, 3)] ?? 'Running'}${elapsed}`;
  });

  readonly stunPhaseText: Signal<string> = computed(() => {
    const p: STUNTestProgress | null = this.stun();
    return STUN_PHASES[Math.min(p?.phase ?? 0, 3)] ?? 'Running';
  });

  constructor() {
    // Outbound choices come from the selected profile's configuration.
    this.profileService.contentChanged.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => void this.loadOutbounds());
    void this.loadOutbounds();
  }

  private async loadOutbounds(): Promise<void> {
    const profile = this.profileService.selected();
    if (!profile) {
      this.outbounds.set([]);
      return;
    }
    try {
      const config = parseConfig<{ outbounds?: { type?: string; tag?: string }[] }>(await this.profileService.readContent(profile.id));
      this.outbounds.set((config.outbounds ?? []).filter((o) => o.tag).map((o) => ({ tag: o.tag!, type: o.type ?? '' })));
    } catch {
      this.outbounds.set([]);
    }
  }

  async runQuality(): Promise<void> {
    if (!this.daemonService.connected()) return;
    this.quality.set(null);
    const abort: AbortController = new AbortController();
    this.qualityAbort = abort;
    this.qualityRunning.set(true);
    try {
      await this.daemonService.networkQualityTest(
        {
          configURL: this.configUrl().trim(),
          outboundTag: this.outboundTag(),
          serial: this.serial(),
          http3: this.http3(),
          maxRuntimeSeconds: Math.max(5, Math.min(this.maxRuntime(), 120)),
        },
        (progress) => {
          this.quality.set(progress);
          if (progress.isFinal) this.qualityRunning.set(false);
        },
        abort.signal,
      );
    } catch (e) {
      if (!abort.signal.aborted) await this.dialogs.error('Quality test failed', e);
    } finally {
      this.qualityRunning.set(false);
      this.qualityAbort = null;
    }
  }

  stopQuality(): void {
    this.qualityAbort?.abort();
  }

  async runStun(): Promise<void> {
    if (!this.daemonService.connected()) return;
    this.stun.set(null);
    const abort: AbortController = new AbortController();
    this.stunAbort = abort;
    this.stunRunning.set(true);
    try {
      await this.daemonService.stunTest(
        { server: this.stunServer().trim(), outboundTag: this.outboundTag() },
        (progress) => {
          this.stun.set(progress);
          if (progress.isFinal) this.stunRunning.set(false);
        },
        abort.signal,
      );
    } catch (e) {
      if (!abort.signal.aborted) await this.dialogs.error('STUN test failed', e);
    } finally {
      this.stunRunning.set(false);
      this.stunAbort = null;
    }
  }

  stopStun(): void {
    this.stunAbort?.abort();
  }

  /** Bits per second → "12.3 Mbps". */
  formatCapacity(bps: number | undefined): string {
    if (!bps) return '—';
    if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} Gbps`;
    if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mbps`;
    if (bps >= 1e3) return `${(bps / 1e3).toFixed(0)} Kbps`;
    return `${bps} bps`;
  }

  accuracyLabel(level: number | undefined): string {
    return level === 2 ? 'high confidence' : level === 1 ? 'medium confidence' : 'low confidence';
  }

  natLabel(value: number | undefined): string {
    return NAT_LABELS[value ?? 0] ?? 'Unknown';
  }

  back(): void {
    this.location.back();
  }
}