import { Location } from '@angular/common';
import { Component, OnDestroy, inject, signal, WritableSignal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { DaemonService } from '../../../core/daemon/daemon.service';
import { GrpcStatus, GrpcWebError } from '../../../core/daemon/daemon-client';
import { USBIPServerStatus, USBSharedDevice } from '../../../core/daemon/models';
import { Dialogs } from '../../../shared/dialogs';

/**
 * USB/IP servers of the running profile: which devices each server shares and their state.
 * Devices of `dynamic` provider servers are supplied over the ProvideUSBDevices stream; this
 * screen watches their state and can detach attached devices.
 */
@Component({
  selector: 'app-usbip-tools',
  imports: [MatButtonModule, MatIconModule, MatTooltipModule],
  template: `
    <div class="page">
      <header class="page-header">
        <button mat-icon-button (click)="back()" matTooltip="Back"><mat-icon>arrow_back</mat-icon></button>
        <h1>USB/IP</h1>
      </header>

      <div class="content">
        @if (!daemonService.connected()) {
          <div class="empty-state">
            <mat-icon>construction</mat-icon>
            <span>Start the service to use USB/IP tools.</span>
          </div>
        } @else if (!servers().length && !unsupported()) {
          <div class="empty-state">
            <mat-icon>update</mat-icon>
            <span>Loading server status…</span>
          </div>
        } @else if (!servers().length) {
          <div class="empty-state">
            <mat-icon>usb</mat-icon>
            <span>This profile has no USB/IP servers.</span>
          </div>
        } @else {
          @for (server of servers(); track server.serverTag) {
            <h2 class="section-title">{{ server.serverTag }}</h2>
            <div class="group">
              @if (!server.devices?.length) {
                <div class="muted">No devices shared.</div>
              }
              @for (device of server.devices ?? []; track device.busId || device.stableId) {
                <div class="device">
                  <mat-icon>usb</mat-icon>
                  <div class="device-info">
                    <div class="device-name">{{ deviceLabel(device) }}</div>
                    <div class="muted mono">
                      {{ device.stableId || device.busId || '' }}
                      @if (device.backend) {
                        · {{ backendLabel(device.backend!) }}
                      }
                    </div>
                  </div>
                  <span class="state" [attr.data-state]="device.state">{{ stateLabel(device.state) }}</span>
                  @if (device.state === 'USB_DEVICE_STATE_ATTACHED') {
                    <button
                      mat-icon-button
                      (click)="detach(device)"
                      [disabled]="detaching()"
                      matTooltip="Detach from the server (best effort)"
                    >
                      <mat-icon>eject</mat-icon>
                    </button>
                  }
                </div>
              }
            </div>
          }
          <p class="muted note">
            Devices of dynamic providers are attached by the client; sing-box reports their state here.
          </p>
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
      padding: 4px 0;
    }
    .device {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 16px;
      .device-info { flex: 1; min-width: 0; }
      .device-name { font-weight: 500; }
      mat-icon { color: var(--mat-sys-on-surface-variant); }
    }
    .state {
      border-radius: 999px;
      padding: 2px 10px;
      font-size: 12px;
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface-variant);
      &[data-state='USB_DEVICE_STATE_ATTACHED'] {
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
      }
    }
    .note { font-size: 12px; margin-top: 16px; }
  `,
})
export class UsbipTools implements OnDestroy {
  readonly daemonService: DaemonService = inject(DaemonService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  private readonly location: Location = inject(Location);

  readonly servers: WritableSignal<USBIPServerStatus[]> = signal<USBIPServerStatus[]>([]);
  /** True once the subscription answered UNIMPLEMENTED (profile has no USB/IP servers). */
  readonly unsupported: WritableSignal<boolean> = signal(false);
  readonly detaching: WritableSignal<boolean> = signal(false);

  private readonly session: AbortController = new AbortController();

  constructor() {
    void this.watch();
  }

  ngOnDestroy(): void {
    this.session.abort();
  }

  private async watch(): Promise<void> {
    while (!this.session.signal.aborted && this.daemonService.connected()) {
      try {
        await this.daemonService.subscribeUSBIPServerStatus(
          (update) => this.servers.set(update.servers ?? []),
          this.session.signal,
        );
      } catch (e) {
        // Profiles without USB/IP servers answer UNIMPLEMENTED: nothing to show.
        if (e instanceof GrpcWebError && e.code === GrpcStatus.UNIMPLEMENTED) {
          this.unsupported.set(true);
          return;
        }
        if (this.session.signal.aborted) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  /**
   * Detaches a device over a short-lived ProvideUSBDevices stream. The core answers with URB
   * requests while the device is live; those are answered with empty responses so the detach
   * completes without a full USB/IP client implementation.
   */
  async detach(device: USBSharedDevice): Promise<void> {
    const confirm: boolean = await this.dialogs.confirm({
      title: 'Detach device',
      message: `Detach ${this.deviceLabel(device)} from the server?`,
      confirm: 'Detach',
      destructive: true,
    });
    if (!confirm) return;
    this.detaching.set(true);
    try {
      const stream = await this.daemonService.provideUSBDevices((message) => {
        const m = message as {
          urbRequest?: { deviceId?: string; seq?: number };
        };
        if (m.urbRequest) {
          // Best-effort: answer the URB with an empty success response so the detach completes
          // without a full USB/IP client implementation.
          stream.send({
            urbResponse: { deviceId: m.urbRequest.deviceId, seq: m.urbRequest.seq ?? 0, status: 0, actualLength: 0 },
          });
        }
      });
      stream.send({ detach: { deviceId: device.stableId || device.busId } });
      // Give the core a moment to acknowledge, then close the provider stream.
      await new Promise((resolve) => setTimeout(resolve, 500));
      stream.halfClose();
      stream.cancel();
      await stream.done.catch(() => undefined);
    } catch (e) {
      await this.dialogs.error('Cannot detach device', e);
    } finally {
      this.detaching.set(false);
    }
  }

  deviceLabel(device: USBSharedDevice): string {
    return device.stableId || device.busId || 'USB device';
  }

  backendLabel(backend: string): string {
    return backend.replace(/^USB_BACKEND_/, '').replaceAll('_', ' ').toLowerCase();
  }

  stateLabel(state: string | undefined): string {
    switch (state) {
      case 'USB_DEVICE_STATE_ATTACHED':
        return 'attached';
      case 'USB_DEVICE_STATE_UNAVAILABLE':
        return 'unavailable';
      default:
        return 'idle';
    }
  }

  back(): void {
    this.location.back();
  }
}