import { Location } from '@angular/common';
import { Component, DestroyRef, computed, inject, input, OnInit, Signal, signal, WritableSignal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { DaemonService } from '../../../core/daemon/daemon.service';
import { GrpcStatus, GrpcWebError } from '../../../core/daemon/daemon-client';
import { NetBirdEndpointStatus, NetBirdExitNodeSelection, NetBirdNetwork, NetBirdPeer, NetBirdPingResponse } from '../../../core/daemon/models';
import { CoreBinaryService } from '../../../core/core-binary.service';
import { Dialogs } from '../../../shared/dialogs';
import { BytesPipe } from '../../../shared/format';

const RESUBSCRIBE_DELAY: number = 2000;

/**
 * One NetBird endpoint (sing-box 1.15+): live status, peers with ping, exit node choice and
 * network toggles, driven by the api service's NetBird RPCs. Cores older than 1.15 answer
 * UNIMPLEMENTED, which turns into a hint instead of an error.
 */
@Component({
  selector: 'app-netbird-endpoint',
  imports: [
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    MatSlideToggleModule,
    MatTooltipModule,
    BytesPipe,
  ],
  styleUrl: '../tailscale/tailscale.scss',
  template: `
    <div class="page">
      <header class="page-header">
        <button mat-icon-button (click)="back()"><mat-icon>arrow_back</mat-icon></button>
        <h1>NetBird<span class="subtitle muted">{{ tag() }}</span></h1>
        @if (status()) {
          <span style="flex: 1"></span>
          @if (status()!.registered) {
            <button mat-stroked-button (click)="logout()">
              <mat-icon>logout</mat-icon> Log out
            </button>
          } @else {
            <button mat-flat-button (click)="login()" [disabled]="busy()">
              <mat-icon>login</mat-icon> Log in
            </button>
          }
        }
      </header>

      @if (unsupported()) {
        <div class="empty-state">
          <mat-icon>info</mat-icon>
          <span>
            NetBird endpoints need sing-box 1.15 or newer (installed: {{ coreBinaryService.version() || 'none' }}).
            Enable prereleases and update it in Settings → Core.
          </span>
        </div>
      } @else if (!status()) {
        <div class="empty-state">
          <mat-progress-spinner diameter="28" mode="indeterminate" />
          <span>{{ connectionError() || 'Connecting to the endpoint…' }}</span>
        </div>
      } @else {
        <div class="content">
          <div class="group">
            <div class="details">
              <dt>State</dt>
              <dd>{{ status()!.status?.stateText || status()!.status?.state || 'unknown' }}</dd>
              @if (status()!.self; as self) {
                <dt>This device</dt>
                <dd>{{ self.hostName || self.fqdn || self.publicKey.slice(0, 12) }}</dd>
                <dt>Addresses</dt>
                <dd>{{ self.netBirdIPs.join(', ') || '—' }}</dd>
                <dt>Connection</dt>
                <dd>{{ self.connection || '—' }}{{ self.relayed ? ' (relayed)' : '' }}</dd>
                <dt>Traffic</dt>
                <dd>↓ {{ self.rxBytes | bytes }} · ↑ {{ self.txBytes | bytes }}</dd>
              }
              @if (status()!.status?.error || status()!.exitNode?.error) {
                <dt>Error</dt>
                <dd>{{ status()!.status?.error || status()!.exitNode?.error }}</dd>
              }
            </div>
          </div>

          <div class="section-row">
            <h2 class="section-title">Exit node</h2>
          </div>
          <div class="group">
            <div class="item">
              <mat-icon class="lead">logout</mat-icon>
              <div class="text">
                <span class="title">Route through</span>
                <span class="sub muted ellipsis">
                  Active: {{ activeExitLabel() }}
                </span>
              </div>
              <mat-select
                class="exit-node"
                [value]="exitChoice()"
                (valueChange)="setExitNode($event)"
                [disabled]="busy()"
              >
                <mat-option value="disabled">No exit node</mat-option>
                <mat-option value="default">Management default</mat-option>
                @for (peer of exitNodePeers(); track peer.publicKey) {
                  <mat-option [value]="'peer:' + peer.publicKey">{{ peer.hostName || peer.fqdn || peer.publicKey.slice(0, 12) }}</mat-option>
                }
              </mat-select>
            </div>
          </div>

          <div class="section-row">
            <h2 class="section-title">Peers</h2>
          </div>
          @if (status()!.peers.length) {
            <div class="group">
              @for (peer of sorted(status()!.peers); track peer.publicKey) {
                <div class="item peer">
                  <span class="dot" [class.online]="!peer.expired"></span>
                  <div class="text">
                    <span class="title ellipsis">{{ peer.hostName || peer.fqdn || peer.publicKey.slice(0, 12) }}</span>
                    <span class="sub muted ellipsis">
                      {{ peer.netBirdIPs.join(', ') || '—' }} · ↓ {{ peer.rxBytes | bytes }} · ↑ {{ peer.txBytes | bytes }}
                      @if (peer.expired) { · expired }
                    </span>
                    @if (pingOf(peer); as ping) {
                      <span class="sub ellipsis" [class.ok]="!ping.error">
                        @if (ping.error) {
                          ping: {{ ping.error }}
                        } @else {
                          ping: {{ ping.latencyMs.toFixed(0) }} ms · {{ ping.isDirect ? 'direct' : 'relayed' }}
                        }
                      </span>
                    }
                  </div>
                  <button
                    mat-icon-button
                    (click)="togglePing(peer)"
                    [matTooltip]="pingging() === peer.publicKey ? 'Stop ping' : 'Ping'"
                  >
                    <mat-icon>{{ pingging() === peer.publicKey ? 'stop_circle' : 'network_ping' }}</mat-icon>
                  </button>
                </div>
              }
            </div>
          } @else {
            <p class="muted hint">No peers reported yet.</p>
          }

          @if (status()!.networks.length) {
            <div class="section-row">
              <h2 class="section-title">Networks</h2>
            </div>
            <div class="group">
              @for (network of status()!.networks; track network.id) {
                <div class="item">
                  <mat-icon class="lead">lan</mat-icon>
                  <div class="text">
                    <span class="title ellipsis">{{ network.id }}</span>
                    <span class="sub muted ellipsis">{{ network.routes.length }} route{{ network.routes.length === 1 ? '' : 's' }}</span>
                  </div>
                  <mat-slide-toggle
                    [checked]="network.enabled"
                    [disabled]="busy()"
                    (change)="toggleNetwork(network)"
                  />
                </div>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class NetBirdEndpoint implements OnInit {
  private readonly daemonService: DaemonService = inject(DaemonService);
  private readonly coreBinaryService: CoreBinaryService = inject(CoreBinaryService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  private readonly location: Location = inject(Location);

  /** Route parameter: the endpoint tag. */
  readonly tag: Signal<string> = input.required<string>();

  readonly status: WritableSignal<NetBirdEndpointStatus | null> = signal<NetBirdEndpointStatus | null>(null);
  /** The installed core answered UNIMPLEMENTED: NetBird needs sing-box 1.15+. */
  readonly unsupported: WritableSignal<boolean> = signal(false);
  readonly connectionError: WritableSignal<string> = signal('');
  readonly busy: WritableSignal<boolean> = signal(false);

  private readonly abort: AbortController = new AbortController();
  private readonly pings: Map<string, AbortController> = new Map<string, AbortController>();
  readonly pingResults: WritableSignal<Record<string, NetBirdPingResponse>> = signal<Record<string, NetBirdPingResponse>>({});
  /** The peer whose ping stream is running. */
  readonly pingging: WritableSignal<string> = signal('');

  readonly exitNodePeers: Signal<NetBirdPeer[]> = computed(() =>
    (this.status()?.peers ?? []).filter((p) => p.exitNodeOption && p.publicKey !== this.status()?.self?.publicKey),
  );

  /** The select's value: "disabled" | "default" | "peer:<publicKey>". */
  readonly exitChoice: Signal<string> = computed(() => {
    const selection: NetBirdExitNodeSelection | undefined = this.status()?.exitNode?.selection;
    if (!selection || selection.mode === 'disabled') return 'disabled';
    if (selection.mode === 'default') return 'default';
    if (selection.mode === 'peer' && selection.publicKey) return `peer:${selection.publicKey}`;
    if (selection.mode === 'network' && selection.networkID) return `network:${selection.networkID}`;
    return 'disabled';
  });

  readonly activeExitLabel: Signal<string> = computed(() => {
    const exit = this.status()?.exitNode;
    if (!exit) return 'unknown';
    const active = exit.ipv4 ?? exit.ipv6;
    if (active) return active.networkID || active.publicKey?.slice(0, 12) || 'unknown';
    return exit.defaultExitNode || (exit.selection?.mode === 'disabled' ? 'none' : exit.selection?.mode ?? 'none');
  });

  readonly sorted: (peers: NetBirdPeer[]) => NetBirdPeer[] = (peers: NetBirdPeer[]) =>
    [...peers].sort((a, b) => Number(b.exitNode) - Number(a.exitNode) || (a.hostName || a.publicKey).localeCompare(b.hostName || b.publicKey));

  pingOf(peer: NetBirdPeer): NetBirdPingResponse | undefined {
    return this.pingResults()[peer.publicKey];
  }

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.abort.abort();
      this.pings.forEach((controller) => controller.abort());
    });
  }

  ngOnInit(): void {
    void this.watch();
  }

  back(): void {
    this.location.back();
  }

  /** Keeps SubscribeNetBirdStatus open for as long as the screen lives, resubscribing on drops. */
  private async watch(): Promise<void> {
    while (!this.abort.signal.aborted) {
      try {
        await this.daemonService.subscribeNetBirdStatus(this.tag(), (status) => {
          this.status.set(status);
          this.unsupported.set(false);
          this.connectionError.set('');
        }, this.abort.signal);
      } catch (e) {
        if (this.abort.signal.aborted) return;
        if (e instanceof GrpcWebError && e.code === GrpcStatus.UNIMPLEMENTED) {
          this.unsupported.set(true);
          return;
        }
        if (!this.daemonService.connected()) {
          this.connectionError.set('The service is not running.');
          return;
        }
        // Transport hiccups retry; the loop keeps the screen live.
      }
      await new Promise((resolve) => setTimeout(resolve, RESUBSCRIBE_DELAY));
    }
  }

  async login(): Promise<void> {
    this.busy.set(true);
    try {
      await this.daemonService.netBirdLogin(this.tag());
      await this.dialogs.toast('NetBird login started — complete it in the browser');
    } catch (e) {
      await this.dialogs.error('Failed to start the NetBird login', e);
    } finally {
      this.busy.set(false);
    }
  }

  async logout(): Promise<void> {
    const confirmed: boolean = await this.dialogs.confirm({
      title: 'Log out',
      message: 'Unregister this device from the NetBird network? It will need the setup key again to reconnect.',
      confirm: 'Log out',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await this.daemonService.netBirdLogout(this.tag());
    } catch (e) {
      await this.dialogs.error('Failed to log out', e);
    }
  }

  async setExitNode(choice: string): Promise<void> {
    if (choice === this.exitChoice()) return;
    this.busy.set(true);
    try {
      let selection: NetBirdExitNodeSelection;
      if (choice.startsWith('peer:')) {
        selection = { mode: 'peer', publicKey: choice.slice('peer:'.length) };
      } else if (choice.startsWith('network:')) {
        selection = { mode: 'network', networkID: choice.slice('network:'.length) };
      } else {
        selection = { mode: choice };
      }
      await this.daemonService.setNetBirdExitNode(this.tag(), selection);
    } catch (e) {
      await this.dialogs.error('Failed to set the exit node', e);
    } finally {
      this.busy.set(false);
    }
  }

  async toggleNetwork(network: NetBirdNetwork): Promise<void> {
    this.busy.set(true);
    try {
      await this.daemonService.setNetBirdNetworks(this.tag(), [network.id], !network.enabled);
    } catch (e) {
      await this.dialogs.error(`Failed to update network ${network.id}`, e);
    } finally {
      this.busy.set(false);
    }
  }

  /** Toggles the continuous ping to one peer; a second click stops it. */
  togglePing(peer: NetBirdPeer): void {
    const running: AbortController | undefined = this.pings.get(peer.publicKey);
    if (running) {
      running.abort();
      this.pings.delete(peer.publicKey);
      this.pingging.set('');
      return;
    }
    const controller: AbortController = new AbortController();
    this.pings.set(peer.publicKey, controller);
    this.pingging.set(peer.publicKey);
    this.daemonService
      .netBirdPing(this.tag(), peer.publicKey, (result) => {
        this.pingResults.update((current) => ({ ...current, [peer.publicKey]: result }));
      }, controller.signal)
      .catch(() => undefined)
      .finally(() => {
        this.pings.delete(peer.publicKey);
        if (this.pingging() === peer.publicKey) this.pingging.set('');
      });
  }
}