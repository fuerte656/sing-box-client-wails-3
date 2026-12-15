import { Component, computed, effect, inject, signal, Signal, WritableSignal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { RouterLink } from '@angular/router';
import { SingBoxService } from '../../core/sing-box.service';
import { CoreBinaryService } from '../../core/core-binary.service';
import { ProfileService } from '../../core/profile.service';
import { DaemonService } from '../../core/daemon/daemon.service';
import { parseConfig } from '../../core/json';
import { stateLabel } from './tailscale/tailscale-utils';
import { TailscaleEndpointStatus } from '../../core/daemon/models';
import { SavedTailscaleEndpoint, TailscaleStateService } from '../../core/daemon/tailscale-state.service';

@Component({
  selector: 'app-tools',
  imports: [RouterLink, MatIconModule, MatListModule],
  template: `
    <div class="page">
      <header class="page-header"><h1>Tools</h1></header>

      @if (singBoxService.status() !== 'started') {
        <div class="empty-state">
          <mat-icon>construction</mat-icon>
          <span>Start the service to use tools.</span>
        </div>
        @if (saved().length) {
          <div class="content">
            <h2 class="section-title">Saved Tailscale state</h2>
            <mat-list class="group">
              @for (endpoint of saved(); track endpoint.endpointTag) {
                <mat-list-item>
                  <mat-icon matListItemIcon>hub</mat-icon>
                  <span matListItemTitle>
                    Tailscale{{ saved().length > 1 ? ' · ' + endpoint.endpointTag : '' }}
                    {{ endpoint.account ? ' · ' + endpoint.account : endpoint.unreadable ? ' · login status unknown' : ' · not logged in' }}
                  </span>
                  <span matListItemLine class="muted">
                    @if (endpoint.configExitNode) {
                      Exit node: {{ endpoint.configExitNode }} (set by the profile)
                    } @else {
                      Exit node: {{ endpoint.exitNode ?? 'none' }}
                    }
                  </span>
                </mat-list-item>
              }
            </mat-list>
          </div>
        }
      } @else if (!daemonService.connected()) {
        <div class="empty-state">
          <mat-icon>update</mat-icon>
          <span>Tools need sing-box 1.14 or newer (installed: {{ coreBinaryService.version() }}). Update it in Settings → Core.</span>
        </div>
      } @else {
        <div class="content">
          <h2 class="section-title">Endpoints</h2>
          @if (daemonService.tailscale().length) {
            <mat-nav-list class="group">
              @for (endpoint of daemonService.tailscale(); track endpoint.endpointTag) {
                <a mat-list-item [routerLink]="['/tools/tailscale', endpoint.endpointTag]">
                  <mat-icon matListItemIcon>hub</mat-icon>
                  <span matListItemTitle>Tailscale</span>
                  <span matListItemLine class="muted">
                    {{ multiple() ? endpoint.endpointTag + ' · ' : '' }}{{ label(endpoint) }}
                  </span>
                </a>
              }
            </mat-nav-list>
          } @else {
            <p class="muted">This profile has no Tailscale endpoints.</p>
          }

          <h2 class="section-title">Utilities</h2>
          <mat-nav-list class="group">
            <a mat-list-item routerLink="/tools/network">
              <mat-icon matListItemIcon>speed</mat-icon>
              <span matListItemTitle>Network tests</span>
              <span matListItemLine class="muted">Quality (capacity, latency) and STUN (NAT) tests</span>
            </a>
            @if (profileFeatures().vpn) {
              <a mat-list-item routerLink="/tools/vpn">
                <mat-icon matListItemIcon>vpn_lock</mat-icon>
                <span matListItemTitle>VPN</span>
                <span matListItemLine class="muted">OpenVPN / OpenConnect status and authentication</span>
              </a>
            }
            @if (profileFeatures().usbip) {
              <a mat-list-item routerLink="/tools/usbip">
                <mat-icon matListItemIcon>usb</mat-icon>
                <span matListItemTitle>USB/IP</span>
                <span matListItemLine class="muted">Shared device status</span>
              </a>
            }
          </mat-nav-list>
        </div>
      }
    </div>
  `,
  styles: `
    :host { display: contents; }
    .page { overflow-y: auto; }
    /* Centered column; the section title stays aligned with the list. */
    .content {
      width: 100%;
      max-width: 720px;
      margin: 0 auto;
    }
    .group {
      border-radius: 16px;
      background: var(--mat-sys-surface-container);
      padding: 4px 0;
    }
  `,
})
export class Tools {
  readonly singBoxService: SingBoxService = inject(SingBoxService);
  readonly daemonService: DaemonService = inject(DaemonService);
  readonly coreBinaryService: CoreBinaryService = inject(CoreBinaryService);
  private readonly profileService: ProfileService = inject(ProfileService);
  readonly multiple: Signal<boolean> = computed(() => this.daemonService.tailscale().length > 1);
  readonly label: (status: TailscaleEndpointStatus) => string = stateLabel;
  private readonly tailscaleStateService: TailscaleStateService = inject(TailscaleStateService);
  /** Saved Tailscale state of the selected profile, shown while the service is stopped. */
  readonly saved: WritableSignal<SavedTailscaleEndpoint[]> = signal<SavedTailscaleEndpoint[]>([]);

  /** Which optional tool entries the selected profile's configuration calls for. */
  private readonly featureCache = signal<{ profileId: number; vpn: boolean; usbip: boolean } | null>(null);
  readonly profileFeatures: Signal<{ vpn: boolean; usbip: boolean }> = computed(() => {
    const cache = this.featureCache();
    const profile = this.profileService.selected();
    if (cache && profile && cache.profileId === profile.id) return { vpn: cache.vpn, usbip: cache.usbip };
    return { vpn: false, usbip: false };
  });

  constructor() {
    effect(() => {
      // Reload when the service stops or another profile is selected.
      if (this.singBoxService.status() !== 'stopped') return;
      this.profileService.selectedId();
      void this.tailscaleStateService.load().then((saved) => this.saved.set(saved));
    });
    effect(() => {
      // Rescan the configuration for VPN / USB/IP entries when the profile or its content changes.
      this.profileService.selectedId();
      this.profileService.contentChanged.subscribe(() => undefined);
      const profile = this.profileService.selected();
      if (!profile) return;
      void this.profileService.readContent(profile.id).then((text) => {
        let vpn = false;
        let usbip = false;
        try {
          const config = parseConfig<ProfileConfig>(text);
          vpn = [
            ...(config.endpoints ?? []),
            ...(config.inbounds ?? []),
            ...(config.outbounds ?? []),
            ...(config.services ?? []),
          ].some((item) => VPN_TYPES.has(item.type ?? '') || USBIP_TYPES.has(item.type ?? ''));
          usbip = [
            ...(config.inbounds ?? []),
            ...(config.outbounds ?? []),
            ...(config.services ?? []),
          ].some((item) => USBIP_TYPES.has(item.type ?? ''));
        } catch {
          // An unreadable profile simply shows no extra entries.
        }
        this.featureCache.set({ profileId: profile.id, vpn, usbip });
      });
    });
  }
}

interface ProfileConfig {
  endpoints?: { type?: string }[];
  inbounds?: { type?: string }[];
  outbounds?: { type?: string }[];
  services?: { type?: string }[];
}

const VPN_TYPES: Set<string> = new Set(['openconnect', 'openvpn-client', 'openvpn-server']);
const USBIP_TYPES: Set<string> = new Set(['usbip-client', 'usbip-server', 'usbip']);
