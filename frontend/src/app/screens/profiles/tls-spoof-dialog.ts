import { Component, computed, inject, signal } from '@angular/core';
import { FormField, form } from '@angular/forms/signals';
import { MatDialogModule, MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { UTLS_FINGERPRINTS } from '../../core/profile-templates';

/** What the TLS spoof helper applies (see edit-profile-content.ts). */
export interface TlsSpoofResult {
  /** False removes utls from every TLS outbound again. */
  enabled: boolean;
  /** OutboundUTLSOptions.fingerprint value; empty keeps the fingerprint implicit. */
  fingerprint: string;
  /** SNI the spoofed ClientHello advertises (optional override). */
  serverName: string;
  /** When true, also writes a tls_spoof action rule field hint below the dialog input. */
  applyToAll: boolean;
}

export interface TlsSpoofDialogData {
  /** Fingerprint currently in effect (empty when utls is off), for pre-filling. */
  currentFingerprint: string;
  currentEnabled: boolean;
  currentServerName: string;
  outboundTags: string[];
}

/**
 * TLS fingerprint ("TLS spoof") helper (feature #8): turns uTLS on for every TLS outbound so
 * the handshake looks like a browser's, with an optional SNI override.
 */
@Component({
  selector: 'app-tls-spoof-dialog',
  imports: [FormField, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatSlideToggleModule],
  template: `
    <h2 mat-dialog-title>TLS fingerprint (uTLS)</h2>
    <mat-dialog-content class="form">
      <mat-slide-toggle [formField]="form.enabled">
        {{ data.currentEnabled ? 'Change fingerprint' : 'Present a browser TLS fingerprint on every TLS outbound' }}
      </mat-slide-toggle>
      @if (enabled()) {
        <mat-form-field appearance="outline">
          <mat-label>Fingerprint</mat-label>
          <mat-select [formField]="form.fingerprint">
            <mat-option value="">implicit (client default)</mat-option>
            @for (f of fingerprints; track f) {
              <mat-option [value]="f">{{ f }}</mat-option>
            }
          </mat-select>
          <mat-hint>
            OutboundTLSOptions.tls.utls; applied to every outbound that enables TLS. Leave the fingerprint
            implicit to only turn uTLS on.
          </mat-hint>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>SNI override</mat-label>
          <input matInput [formField]="form.serverName" placeholder="keep each outbound's server_name" />
        </mat-form-field>
        @if (data.outboundTags.length) {
          <p class="muted">
            Affects {{ data.outboundTags.length }} outbound{{ data.outboundTags.length > 1 ? 's' : '' }}:
            {{ data.outboundTags.join(', ') }}
          </p>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="cancel()">Cancel</button>
      <button mat-flat-button (click)="apply()">{{ data.currentEnabled ? 'Apply' : 'Enable' }}</button>
    </mat-dialog-actions>
  `,
  styles: `
    :host { display: block; }
    .form { display: flex; flex-direction: column; gap: 4px; min-width: 420px; }
  `,
})
export class TlsSpoofDialog {
  private readonly dialogRef: MatDialogRef<TlsSpoofDialog, TlsSpoofResult | null> = inject(MatDialogRef);
  readonly data: TlsSpoofDialogData = inject(MAT_DIALOG_DATA);
  readonly fingerprints: string[] = UTLS_FINGERPRINTS;

  /** The dialog's inputs, as one signal-form model. */
  private readonly model = signal({
    enabled: this.data.currentEnabled,
    fingerprint: this.data.currentFingerprint,
    serverName: this.data.currentServerName,
  });
  readonly form = form(this.model);
  readonly enabled = computed(() => this.model().enabled);
  readonly fingerprint = computed(() => this.model().fingerprint);
  readonly serverName = computed(() => this.model().serverName);
  /** Never edited in the UI; the helper always targets every TLS outbound. */
  readonly applyToAll: boolean = true;

  cancel(): void {
    this.dialogRef.close(null);
  }

  apply(): void {
    this.dialogRef.close({
      enabled: this.enabled(),
      fingerprint: this.fingerprint(),
      serverName: this.serverName().trim(),
      applyToAll: this.applyToAll,
    });
  }
}