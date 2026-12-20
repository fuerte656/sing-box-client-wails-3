import { Location } from '@angular/common';
import { Component, DestroyRef, OnDestroy, inject, signal, WritableSignal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { DaemonService } from '../../../core/daemon/daemon.service';
import { GrpcStatus, GrpcWebError } from '../../../core/daemon/daemon-client';
import {
  OpenConnectAuthFormField,
  OpenConnectEndpointStatus,
  OpenConnectStatusUpdate,
  OpenVPNEndpointStatus,
  OpenVPNStatusUpdate,
} from '../../../core/daemon/models';
import { PlatformService } from '../../../core/platform/platform.service';
import { Dialogs } from '../../../shared/dialogs';

/** Authentication state of one challenge being answered (per endpoint tag). */
interface AuthDraft {
  /** OpenConnect form values by submission key. */
  values: Record<string, string>;
  username: string;
  password: string;
  secret: string;
  busy: boolean;
}

function emptyDraft(): AuthDraft {
  return { values: {}, username: '', password: '', secret: '', busy: false };
}

/**
 * OpenVPN and OpenConnect endpoints of the running profile: connection state, tunnel info and
 * interactive authentication (form, password and TOTP challenges), driven by the 1.14 API
 * service's Subscribe/Submit RPCs.
 */
@Component({
  selector: 'app-vpn-tools',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatTooltipModule,
  ],
  template: `
    <div class="page">
      <header class="page-header">
        <button mat-icon-button (click)="back()" matTooltip="Back"><mat-icon>arrow_back</mat-icon></button>
        <h1>VPN</h1>
      </header>

      <div class="content">
        @if (!daemonService.connected()) {
          <div class="empty-state">
            <mat-icon>construction</mat-icon>
            <span>Start the service to use VPN tools.</span>
          </div>
        } @else if (!openconnect().length && !openvpn().length && !unsupported()) {
          <div class="empty-state">
            <mat-icon>update</mat-icon>
            <span>Loading endpoint status…</span>
          </div>
        } @else if (!openconnect().length && !openvpn().length) {
          <div class="empty-state">
            <mat-icon>vpn_lock</mat-icon>
            <span>This profile has no OpenVPN or OpenConnect endpoints.</span>
          </div>
        } @else {
          @for (endpoint of openconnect(); track endpoint.endpointTag) {
            <h2 class="section-title">OpenConnect{{ openconnect().length > 1 ? ' · ' + endpoint.endpointTag : '' }}</h2>
            <div class="group">
              <div class="state-row">
                <span class="state" [attr.data-state]="endpoint.state">{{ endpoint.stateText || endpoint.state || 'unknown' }}</span>
                <span class="spacer"></span>
                @if (endpoint.tunnelInfo?.server) {
                  <span class="muted mono">{{ endpoint.tunnelInfo!.server }}</span>
                }
              </div>
              @if (endpoint.error) {
                <div class="error">{{ endpoint.error }}</div>
              }
              @if (endpoint.tunnelInfo) {
                <div class="tunnel mono">
                  @if (endpoint.tunnelInfo!.ipv4?.length) {
                    <div>IPv4: {{ endpoint.tunnelInfo!.ipv4!.join(', ') }}</div>
                  }
                  @if (endpoint.tunnelInfo!.dns?.length) {
                    <div>DNS: {{ endpoint.tunnelInfo!.dns!.join(', ') }}</div>
                  }
                  @if (endpoint.tunnelInfo!.mtu) {
                    <div>MTU: {{ endpoint.tunnelInfo!.mtu }}</div>
                  }
                  @if (endpoint.tunnelInfo!.connectedSince) {
                    <div>Connected: {{ connectedText(endpoint.tunnelInfo!.connectedSince!) }}</div>
                  }
                </div>
              }
              @if (endpoint.authChallenge) {
                <div class="challenge">
                  @if (endpoint.authChallenge!.banner) {
                    <div class="banner">{{ endpoint.authChallenge!.banner }}</div>
                  }
                  @if (endpoint.authChallenge!.message) {
                    <div>{{ endpoint.authChallenge!.message }}</div>
                  }
                  @if (endpoint.authChallenge!.error) {
                    <div class="error">{{ endpoint.authChallenge!.error }}</div>
                  }
                  @if (endpoint.authChallenge!.form?.fields?.length) {
                    @for (field of endpoint.authChallenge!.form!.fields!; track field.submissionKey) {
                      <mat-form-field appearance="outline" subscriptSizing="dynamic" class="field">
                        <mat-label>{{ field.label || field.name || field.submissionKey }}</mat-label>
                        @if (field.options?.length) {
                          <mat-select
                            [value]="draft(endpoint.endpointTag).values[field.submissionKey] ?? ''"
                            (valueChange)="setField(endpoint.endpointTag, field.submissionKey, $event)"
                          >
                            @for (option of field.options!; track option.value) {
                              <mat-option [value]="option.value">{{ option.label || option.value }}</mat-option>
                            }
                          </mat-select>
                        } @else {
                          <input
                            matInput
                            [type]="isSecretField(field) ? 'password' : 'text'"
                            [value]="draft(endpoint.endpointTag).values[field.submissionKey] ?? field.value ?? ''"
                            (input)="setField(endpoint.endpointTag, field.submissionKey, $any($event.target).value)"
                          />
                        }
                      </mat-form-field>
                    }
                  }
                  @if (endpoint.authChallenge!.browser) {
                    <div class="browser">
                      This challenge continues in a web browser:
                      <a
                        role="link"
                        tabindex="0"
                        (click)="openUrl(endpoint.authChallenge!.browser!.url)"
                        (keydown.enter)="openUrl(endpoint.authChallenge!.browser!.url)"
                        >{{ endpoint.authChallenge!.browser!.url }}</a
                      >
                      @if (endpoint.authChallenge!.browser!.cookieNames?.length) {
                        <div class="muted">
                          Sign in, then the core picks up the {{ endpoint.authChallenge!.browser!.cookieNames!.join(', ') }}
                          cookie{{ endpoint.authChallenge!.browser!.cookieNames!.length > 1 ? 's' : '' }} itself.
                        </div>
                      }
                    </div>
                  }
                  <div class="actions">
                    @if (endpoint.authChallenge!.form?.fields?.length) {
                      <button
                        mat-flat-button
                        (click)="submitOpenConnect(endpoint)"
                        [disabled]="draft(endpoint.endpointTag).busy"
                      >
                        Submit
                      </button>
                    }
                    <button mat-stroked-button (click)="cancelOpenConnect(endpoint)" [disabled]="draft(endpoint.endpointTag).busy">
                      Cancel
                    </button>
                  </div>
                </div>
              }
            </div>
          }

          @for (endpoint of openvpn(); track endpoint.endpointTag) {
            <h2 class="section-title">OpenVPN{{ openvpn().length > 1 ? ' · ' + endpoint.endpointTag : '' }}</h2>
            <div class="group">
              <div class="state-row">
                <span class="state" [attr.data-state]="endpoint.state">{{ endpoint.stateText || endpoint.state || 'unknown' }}</span>
                <span class="spacer"></span>
                @if (endpoint.tunnelInfo?.server) {
                  <span class="muted mono">{{ endpoint.tunnelInfo!.server }}</span>
                }
              </div>
              @if (endpoint.error) {
                <div class="error">{{ endpoint.error }}</div>
              }
              @if (endpoint.tunnelInfo) {
                <div class="tunnel mono">
                  @if (endpoint.tunnelInfo!.ipv4?.length) {
                    <div>IPv4: {{ endpoint.tunnelInfo!.ipv4!.join(', ') }}</div>
                  }
                  @if (endpoint.tunnelInfo!.dns?.length) {
                    <div>DNS: {{ endpoint.tunnelInfo!.dns!.join(', ') }}</div>
                  }
                  @if (endpoint.tunnelInfo!.cipher) {
                    <div>Cipher: {{ endpoint.tunnelInfo!.cipher }}</div>
                  }
                  @if (endpoint.tunnelInfo!.connectedSince) {
                    <div>Connected: {{ connectedText(endpoint.tunnelInfo!.connectedSince!) }}</div>
                  }
                </div>
              }
              @if (endpoint.challenge) {
                <div class="challenge">
                  @if (endpoint.challenge!.message) {
                    <div>{{ endpoint.challenge!.message }}</div>
                  }
                  @if (endpoint.challenge!.previousError) {
                    <div class="error">{{ endpoint.challenge!.previousError }}</div>
                  }
                  @if (endpoint.challenge!.username) {
                    <mat-form-field appearance="outline" subscriptSizing="dynamic" class="field">
                      <mat-label>Username</mat-label>
                      <input
                        matInput
                        [value]="draft(endpoint.endpointTag).username || endpoint.challenge!.username"
                        (input)="setPlain(endpoint.endpointTag, 'username', $any($event.target).value)"
                      />
                    </mat-form-field>
                  }
                  <mat-form-field appearance="outline" subscriptSizing="dynamic" class="field">
                    <mat-label>{{ endpoint.challenge!.secretMessage ? 'Password / secret' : 'Password' }}</mat-label>
                    <input
                      matInput
                      [type]="endpoint.challenge!.echo === false ? 'password' : 'text'"
                      [value]="draft(endpoint.endpointTag).password"
                      (input)="setPlain(endpoint.endpointTag, 'password', $any($event.target).value)"
                    />
                  </mat-form-field>
                  @if (endpoint.challenge!.secretMessage) {
                    <mat-form-field appearance="outline" subscriptSizing="dynamic" class="field">
                      <mat-label>TOTP / secret</mat-label>
                      <input
                        matInput
                        [value]="draft(endpoint.endpointTag).secret"
                        (input)="setPlain(endpoint.endpointTag, 'secret', $any($event.target).value)"
                      />
                    </mat-form-field>
                  }
                  @if (endpoint.challenge!.url) {
                    <div class="muted">
                      More at
                      <a role="link" tabindex="0" (click)="openUrl(endpoint.challenge!.url!)" (keydown.enter)="openUrl(endpoint.challenge!.url!)"
                        >{{ endpoint.challenge!.url }}</a
                      >
                    </div>
                  }
                  <div class="actions">
                    <button mat-flat-button (click)="submitOpenVPN(endpoint)" [disabled]="draft(endpoint.endpointTag).busy">
                      Submit
                    </button>
                    <button mat-stroked-button (click)="cancelOpenVPN(endpoint)" [disabled]="draft(endpoint.endpointTag).busy">
                      Cancel
                    </button>
                  </div>
                </div>
              }
            </div>
          }
        }
      </div>
    </div>
  `,
  styles: `
    :host { display: contents; }
    .page { overflow-y: auto; }
    .content { width: 100%; max-width: 720px; margin: 0 auto; }
    .group {
      border-radius: 16px;
      background: var(--mat-sys-surface-container);
      padding: 12px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .state-row { display: flex; align-items: center; gap: 8px; }
    .spacer { flex: 1; }
    .state {
      border-radius: 999px;
      padding: 2px 10px;
      font-size: 12px;
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface-variant);
      &[data-state*='CONNECTED' i], &[data-state*='RUNNING' i] {
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
      }
      &[data-state*='ERROR' i], &[data-state*='FAILED' i] {
        background: var(--mat-sys-error-container);
        color: var(--mat-sys-on-error-container);
      }
    }
    .tunnel { font-size: 12px; color: var(--mat-sys-on-surface-variant); }
    .challenge {
      border-top: 1px solid var(--mat-sys-outline-variant);
      padding-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      .banner { font-weight: 500; }
      .field { width: 100%; }
      .browser a, .muted a { color: var(--mat-sys-primary); cursor: pointer; word-break: break-all; }
      .actions { display: flex; gap: 8px; margin-top: 8px; }
    }
    .error { color: var(--mat-sys-error); font-size: 13px; white-space: pre-wrap; }
  `,
})
export class VpnTools implements OnDestroy {
  readonly daemonService: DaemonService = inject(DaemonService);
  private readonly platformService: PlatformService = inject(PlatformService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  private readonly location: Location = inject(Location);
  private readonly destroyRef: DestroyRef = inject(DestroyRef);

  readonly openconnect: WritableSignal<OpenConnectEndpointStatus[]> = signal<OpenConnectEndpointStatus[]>([]);
  readonly openvpn: WritableSignal<OpenVPNEndpointStatus[]> = signal<OpenVPNEndpointStatus[]>([]);
  /** True once both subscriptions answered UNIMPLEMENTED (profile has neither endpoint type). */
  readonly unsupported: WritableSignal<boolean> = signal(false);

  private readonly session: AbortController = new AbortController();
  private readonly drafts = new Map<string, WritableSignal<AuthDraft>>();

  constructor() {
    void this.watch();
  }

  ngOnDestroy(): void {
    this.session.abort();
  }

  private async watch(): Promise<void> {
    while (!this.session.signal.aborted && this.daemonService.connected()) {
      let alive = 0;
      const tasks: Promise<void>[] = [
        this.watchOpenConnect(() => (alive += 1)),
        this.watchOpenVPN(() => (alive += 1)),
      ];
      await Promise.allSettled(tasks);
      if (this.session.signal.aborted) return;
      // Both streams ending immediately with UNIMPLEMENTED means the profile has no VPN endpoints.
      if (alive < 2) this.unsupported.set(true);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  private async watchOpenConnect(onStart: () => void): Promise<void> {
    try {
      onStart();
      await this.daemonService.subscribeOpenConnectStatus(
        (update: OpenConnectStatusUpdate) => this.openconnect.set(update.endpoints ?? []),
        this.session.signal,
      );
    } catch (e) {
      if (!(e instanceof GrpcWebError) || e.code !== GrpcStatus.UNIMPLEMENTED) {
        if (!this.session.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  private async watchOpenVPN(onStart: () => void): Promise<void> {
    try {
      onStart();
      await this.daemonService.subscribeOpenVPNStatus(
        (update: OpenVPNStatusUpdate) => this.openvpn.set(update.endpoints ?? []),
        this.session.signal,
      );
    } catch (e) {
      if (!(e instanceof GrpcWebError) || e.code !== GrpcStatus.UNIMPLEMENTED) {
        if (!this.session.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  draft(endpointTag: string): AuthDraft {
    let draft: WritableSignal<AuthDraft> | undefined = this.drafts.get(endpointTag);
    if (!draft) {
      draft = signal<AuthDraft>(emptyDraft());
      this.drafts.set(endpointTag, draft);
    }
    return draft();
  }

  setField(endpointTag: string, key: string, value: string): void {
    const d: AuthDraft = this.draft(endpointTag);
    this.drafts.get(endpointTag)!.set({ ...d, values: { ...d.values, [key]: value } });
  }

  /** Updates a plain (non-form) draft field of an OpenVPN challenge. */
  setPlain(endpointTag: string, key: 'username' | 'password' | 'secret', value: string): void {
    const d: AuthDraft = this.draft(endpointTag);
    this.drafts.get(endpointTag)!.set({ ...d, [key]: value });
  }

  isSecretField(field: OpenConnectAuthFormField): boolean {
    return /pass|secret|token|otp/i.test(`${field.kind ?? ''} ${field.name ?? ''}`);
  }

  async submitOpenConnect(endpoint: OpenConnectEndpointStatus): Promise<void> {
    const challenge = endpoint.authChallenge;
    if (!challenge) return;
    const d: AuthDraft = this.draft(endpoint.endpointTag);
    this.drafts.get(endpoint.endpointTag)!.set({ ...d, busy: true });
    try {
      await this.daemonService.submitOpenConnectAuth({
        endpointTag: endpoint.endpointTag,
        challengeID: challenge.id,
        form: { values: d.values },
      });
      this.drafts.get(endpoint.endpointTag)!.set(emptyDraft());
    } catch (e) {
      await this.dialogs.error('Authentication failed', e);
      this.drafts.get(endpoint.endpointTag)!.set({ ...this.draft(endpoint.endpointTag), busy: false });
    }
  }

  async cancelOpenConnect(endpoint: OpenConnectEndpointStatus): Promise<void> {
    const challenge = endpoint.authChallenge;
    if (!challenge) return;
    try {
      await this.daemonService.cancelOpenConnectAuth({
        endpointTag: endpoint.endpointTag,
        challengeID: challenge.id,
      });
    } catch (e) {
      await this.dialogs.error('Cannot cancel authentication', e);
    }
  }

  async submitOpenVPN(endpoint: OpenVPNEndpointStatus): Promise<void> {
    const challenge = endpoint.challenge;
    if (!challenge) return;
    const d: AuthDraft = this.draft(endpoint.endpointTag);
    this.drafts.get(endpoint.endpointTag)!.set({ ...d, busy: true });
    try {
      await this.daemonService.submitOpenVPNChallenge({
        endpointTag: endpoint.endpointTag,
        challengeID: challenge.id,
        username: d.username || challenge.username,
        password: d.password,
        secret: d.secret,
      });
      this.drafts.get(endpoint.endpointTag)!.set(emptyDraft());
    } catch (e) {
      await this.dialogs.error('Authentication failed', e);
      this.drafts.get(endpoint.endpointTag)!.set({ ...this.draft(endpoint.endpointTag), busy: false });
    }
  }

  async cancelOpenVPN(endpoint: OpenVPNEndpointStatus): Promise<void> {
    const challenge = endpoint.challenge;
    if (!challenge) return;
    try {
      await this.daemonService.cancelOpenVPNChallenge({ endpointTag: endpoint.endpointTag, challengeID: challenge.id });
    } catch (e) {
      await this.dialogs.error('Cannot cancel authentication', e);
    }
  }

  openUrl(url: string): void {
    void this.platformService.openUrl(url);
  }

  connectedText(sinceSeconds: number): string {
    const seconds: number = Math.max(0, Math.round(Date.now() / 1000 - sinceSeconds));
    const h: number = Math.floor(seconds / 3600);
    const m: number = Math.floor((seconds % 3600) / 60);
    return h ? `${h}h ${m}m` : m ? `${m}m` : `${seconds}s`;
  }

  back(): void {
    this.location.back();
  }
}