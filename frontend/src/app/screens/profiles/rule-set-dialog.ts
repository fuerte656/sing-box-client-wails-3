import { Component, computed, inject, signal } from '@angular/core';
import { FormField, form } from '@angular/forms/signals';
import { MatDialogModule, MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';

/** What the rule-set helper inserts into a configuration (see edit-profile-content.ts). */
export interface RuleSetResult {
  /** The rule_set entry to append (or merge in when its tags already exist). */
  ruleSet: Record<string, unknown>;
  /** The route rule to prepend when the dialog also built one. */
  rule?: Record<string, unknown>;
}

export interface RuleSetDialogData {
  /** Outbound tags offered as the rule's target. */
  outboundTags: string[];
}

/**
 * Builds a rule-set entry (remote URL or local file, source or binary format, multi-tag,
 * initial_path) plus an optional route rule that matches the set (feature #10).
 */
/** The dialog's inputs, as one signal-form model. */
interface RuleSetModel {
  tags: string;
  source: 'remote' | 'local';
  format: 'source' | 'binary';
  url: string;
  updateInterval: string;
  path: string;
  initialPathEnabled: boolean;
  initialPath: string;
  withRule: boolean;
  ruleType: string;
  ruleMatch: string;
  ruleOutbound: string;
}

@Component({
  selector: 'app-rule-set-dialog',
  imports: [
    FormField,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatSlideToggleModule,
  ],
  template: `
    <h2 mat-dialog-title>Rule-set helper</h2>
    <mat-dialog-content class="form">
      <mat-form-field appearance="outline">
        <mat-label>Tags (comma separated)</mat-label>
        <input matInput [formField]="form.tags" placeholder="my-ruleset" />
        <mat-hint>Several tags share one rule-set; rules can reference the set by any of its tags.</mat-hint>
      </mat-form-field>

      <div class="pair">
        <mat-form-field appearance="outline">
          <mat-label>Source</mat-label>
          <mat-select [formField]="form.source">
            <mat-option value="remote">Remote URL</mat-option>
            <mat-option value="local">Local file</mat-option>
          </mat-select>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Format</mat-label>
          <mat-select [formField]="form.format">
            <mat-option value="source">source (JSON)</mat-option>
            <mat-option value="binary">binary (.srs)</mat-option>
          </mat-select>
        </mat-form-field>
      </div>

      @if (source() === 'remote') {
        <mat-form-field appearance="outline">
          <mat-label>URL</mat-label>
          <input matInput [formField]="form.url" placeholder="https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geo-site-standard-cn.srs" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Update interval</mat-label>
          <input matInput [formField]="form.updateInterval" placeholder="72h" />
          <mat-hint>Like 24h, 72h, 168h; empty disables automatic updates.</mat-hint>
        </mat-form-field>
      } @else {
        <mat-form-field appearance="outline">
          <mat-label>Path</mat-label>
          <input matInput [formField]="form.path" placeholder="/path/to/ruleset.srs" />
        </mat-form-field>
      }

      @if (source() === 'remote') {
        <div class="pair">
          <mat-slide-toggle [formField]="form.initialPathEnabled">initial_path</mat-slide-toggle>
          @if (initialPathEnabled()) {
            <mat-form-field appearance="outline">
              <mat-label>Initial file</mat-label>
              <input matInput [formField]="form.initialPath" placeholder="/path/to/ruleset.srs" />
            </mat-form-field>
          }
        </div>
      }

      <mat-slide-toggle [formField]="form.withRule">Add a route rule that uses this rule-set</mat-slide-toggle>
      @if (withRule()) {
        <div class="pair">
          <mat-form-field appearance="outline" class="grow">
            <mat-label>Rule type</mat-label>
            <mat-select [formField]="form.ruleType">
              <mat-option value="rule_set">rule_set (match by tags)</mat-option>
              <mat-option value="domain">domain</mat-option>
              <mat-option value="domain_suffix">domain_suffix</mat-option>
              <mat-option value="domain_keyword">domain_keyword</mat-option>
              <mat-option value="geoip">geoip</mat-option>
            </mat-select>
          </mat-form-field>
          <mat-form-field appearance="outline" class="grow">
            <mat-label>Match value(s)</mat-label>
            <input matInput [formField]="form.ruleMatch" placeholder="example.com, .example.org" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Outbound</mat-label>
            <mat-select [formField]="form.ruleOutbound">
              @for (tag of data.outboundTags; track tag) {
                <mat-option [value]="tag">{{ tag }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
        </div>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="cancel()">Cancel</button>
      <button mat-flat-button (click)="apply()">Insert</button>
    </mat-dialog-actions>
  `,
  styles: `
    :host { display: block; }
    .form { display: flex; flex-direction: column; gap: 4px; min-width: 480px; }
    .pair { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; }
  `,
})
export class RuleSetDialog {
  private readonly dialogRef: MatDialogRef<RuleSetDialog, RuleSetResult | null> = inject(MatDialogRef);
  readonly data: RuleSetDialogData = inject(MAT_DIALOG_DATA);

  private readonly model = signal<RuleSetModel>({
    tags: '',
    source: 'remote',
    format: 'source',
    url: '',
    updateInterval: '72h',
    path: '',
    initialPathEnabled: false,
    initialPath: '',
    withRule: true,
    ruleType: 'rule_set',
    ruleMatch: '',
    ruleOutbound: this.data.outboundTags[0] ?? '',
  });
  readonly form = form(this.model);
  readonly tags = computed(() => this.model().tags);
  readonly source = computed(() => this.model().source);
  readonly format = computed(() => this.model().format);
  readonly url = computed(() => this.model().url);
  readonly updateInterval = computed(() => this.model().updateInterval);
  readonly path = computed(() => this.model().path);
  readonly initialPathEnabled = computed(() => this.model().initialPathEnabled);
  readonly initialPath = computed(() => this.model().initialPath);
  readonly withRule = computed(() => this.model().withRule);
  readonly ruleType = computed(() => this.model().ruleType);
  readonly ruleMatch = computed(() => this.model().ruleMatch);
  readonly ruleOutbound = computed(() => this.model().ruleOutbound);

  cancel(): void {
    this.dialogRef.close(null);
  }

  apply(): void {
    const tags: string[] = this.tags()
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (!tags.length) return;
    const ruleSet: Record<string, unknown> =
      this.source() === 'remote'
        ? {
            type: 'remote',
            tag: tags.length === 1 ? tags[0] : tags,
            format: this.format(),
            url: this.url().trim(),
            ...(this.updateInterval().trim() ? { update_interval: this.updateInterval().trim() } : {}),
            ...(this.initialPathEnabled() && this.initialPath().trim() ? { initial_path: this.initialPath().trim() } : {}),
          }
        : {
            type: 'local',
            tag: tags.length === 1 ? tags[0] : tags,
            format: this.format(),
            path: this.path().trim(),
          };
    if (this.source() === 'remote' && !ruleSet['url']) return;
    if (this.source() === 'local' && !ruleSet['path']) return;

    let rule: Record<string, unknown> | undefined;
    if (this.withRule() && this.ruleOutbound()) {
      rule = { outbound: this.ruleOutbound() };
      if (this.ruleType() === 'rule_set') {
        rule['rule_set'] = tags;
      } else if (this.ruleType() === 'geoip') {
        rule['geoip'] = this.ruleMatch()
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean);
      } else if (this.ruleMatch().trim()) {
        const values: string[] = this.ruleMatch()
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean);
        rule[this.ruleType()] = values.length === 1 ? values[0] : values;
      }
    }
    this.dialogRef.close({ ruleSet, rule });
  }
}