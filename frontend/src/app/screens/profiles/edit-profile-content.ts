import { Location } from '@angular/common';
import { Component, computed, effect, inject, input, Signal, InputSignal, signal, viewChild, WritableSignal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { CoreBinaryService } from '../../core/core-binary.service';
import { parseConfig } from '../../core/json';
import { Profile, ProfileService, validateJson } from '../../core/profile.service';
import { Dialogs } from '../../shared/dialogs';
import { JsonEditor } from '../../shared/json-editor';
import { RuleSetDialog, RuleSetResult } from './rule-set-dialog';
import { TlsSpoofDialog, TlsSpoofResult } from './tls-spoof-dialog';

/** A parsed configuration with the sections the helpers rewrite. */
interface HelperConfig {
  outbounds?: Record<string, any>[];
  rule_set?: Record<string, any>[];
  route?: { rules?: Record<string, any>[] } & Record<string, any>;
  [key: string]: any;
}

@Component({
  selector: 'app-edit-profile-content',
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, MatMenuModule, MatTooltipModule, JsonEditor],
  templateUrl: './edit-profile-content.html',
  styleUrl: './edit-profile-content.scss',
  // Global shortcuts listen on the host so the template has no interaction handler on the page
  // container (which would make it an accessible-focus target for no reason).
  host: { '(keydown)': 'onKeydown($event)' },
})
export class EditProfileContent {
  private readonly profileService: ProfileService = inject(ProfileService);
  private readonly coreBinaryService: CoreBinaryService = inject(CoreBinaryService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  private readonly location: Location = inject(Location);
  private readonly dialog: MatDialog = inject(MatDialog);
  private readonly editor: Signal<JsonEditor> = viewChild.required(JsonEditor);

  /** Route parameter. */
  readonly id: InputSignal<string> = input.required<string>();

  readonly profile: Signal<Profile | undefined> = computed(() => this.profileService.get(Number(this.id())));
  readonly readOnly: Signal<boolean> = computed(() => this.profile()?.type === 'remote');
  readonly original: WritableSignal<string> = signal('');
  readonly content: WritableSignal<string> = signal('');
  readonly loading: WritableSignal<boolean> = signal(true);
  readonly busy: WritableSignal<boolean> = signal(false);
  readonly dirty: Signal<boolean> = computed(() => !this.loading() && this.content() !== this.original());

  constructor() {
    effect(() => {
      const id: number = Number(this.id());
      void this.profileService.readContent(id).then((text) => {
        this.original.set(text);
        this.content.set(text);
        this.loading.set(false);
      });
    });
  }

  format(): void {
    try {
      this.editor().format();
    } catch (e) {
      void this.dialogs.error('Cannot format', e);
    }
  }

  async check(): Promise<void> {
    this.busy.set(true);
    try {
      const error: string | null = await this.coreBinaryService.check(this.content());
      if (error) await this.dialogs.error('Configuration check failed', error);
      else this.dialogs.toast('Configuration is valid');
    } catch (e) {
      await this.dialogs.error('Configuration check failed', e);
    } finally {
      this.busy.set(false);
    }
  }

  async save(): Promise<void> {
    const profile: Profile | undefined = this.profile();
    if (!profile) return;
    try {
      validateJson(this.content());
    } catch (e) {
      await this.dialogs.error('Cannot save', e);
      return;
    }
    this.busy.set(true);
    try {
      await this.profileService.writeContent(profile.id, this.content());
      this.original.set(this.content());
      this.dialogs.toast('Configuration saved');
    } catch (e) {
      await this.dialogs.error('Failed to save configuration', e);
    } finally {
      this.busy.set(false);
    }
  }

  async back(): Promise<void> {
    if (this.dirty()) {
      const discard: boolean = await this.dialogs.confirm({
        title: 'Unsaved changes',
        message: 'Discard your changes to this configuration?',
        confirm: 'Discard',
        destructive: true,
      });
      if (!discard) return;
    }
    this.location.back();
  }

  onKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (this.dirty() && !this.readOnly()) void this.save();
    }
  }

  /** Rule-set helper: inserts a rule_set entry (and optionally a matching route rule). */
  async insertRuleSet(): Promise<void> {
    let config: HelperConfig;
    try {
      config = parseConfig<HelperConfig>(this.content());
    } catch (e) {
      await this.dialogs.error('Cannot edit configuration', e);
      return;
    }
    const result: RuleSetResult | null =
      (await firstValueFrom(
        this.dialog
          .open<RuleSetDialog, unknown, RuleSetResult | null>(RuleSetDialog, {
            data: { outboundTags: this.outboundTags(config) },
            width: '560px',
          })
          .afterClosed(),
      )) ?? null;
    if (!result) return;
    config.rule_set ??= [];
    const existing: Record<string, any> | undefined = config.rule_set.find(
      (set) => this.sameTags(set['tag'], result.ruleSet['tag']),
    );
    if (existing) Object.assign(existing, result.ruleSet);
    else config.rule_set.push(result.ruleSet);
    if (result.rule) {
      config.route ??= {};
      config.route.rules ??= [];
      config.route.rules.unshift(result.rule);
    }
    this.content.set(`${JSON.stringify(config, null, 2)}\n`);
  }

  /** TLS fingerprint helper: turns uTLS on (or off) for every TLS outbound. */
  async tlsSpoof(): Promise<void> {
    let config: HelperConfig;
    try {
      config = parseConfig<HelperConfig>(this.content());
    } catch (e) {
      await this.dialogs.error('Cannot edit configuration', e);
      return;
    }
    const tlsOutbounds: Record<string, any>[] = (config.outbounds ?? []).filter(
      (o) => o['tls'] && typeof o['tls'] === 'object',
    );
    const first: Record<string, any> | undefined = tlsOutbounds[0];
    const utls: Record<string, any> | undefined = first?.['tls']?.['utls'];
    const result: TlsSpoofResult | null =
      (await firstValueFrom(
        this.dialog
          .open<TlsSpoofDialog, unknown, TlsSpoofResult | null>(TlsSpoofDialog, {
            data: {
              currentEnabled: !!utls?.['enabled'],
              currentFingerprint: typeof utls?.['fingerprint'] === 'string' ? utls['fingerprint'] : '',
              currentServerName:
                typeof first?.['tls']?.['server_name'] === 'string' ? first['tls']['server_name'] : '',
              outboundTags: this.outboundTags(config),
            },
            width: '480px',
          })
          .afterClosed(),
      )) ?? null;
    if (!result) return;
    if (!tlsOutbounds.length) {
      this.dialogs.toast('No TLS outbounds to apply the fingerprint to');
      return;
    }
    for (const outbound of tlsOutbounds) {
      const tls: Record<string, any> = outbound['tls'];
      tls['enabled'] ??= true;
      if (result.enabled) {
        tls['utls'] = { enabled: true, ...(result.fingerprint ? { fingerprint: result.fingerprint } : {}) };
        if (result.serverName) tls['server_name'] = result.serverName;
      } else {
        delete tls['utls'];
      }
    }
    this.content.set(`${JSON.stringify(config, null, 2)}\n`);
    this.dialogs.toast(result.enabled ? 'TLS fingerprint applied; re-check before saving' : 'TLS fingerprint removed');
  }

  private outboundTags(config: HelperConfig): string[] {
    return (config.outbounds ?? [])
      .map((o) => o['tag'])
      .filter((t): t is string => typeof t === 'string' && !!t);
  }

  private sameTags(a: unknown, b: unknown): boolean {
    const list = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map(String).sort();
    const left: string[] = list(a);
    const right: string[] = list(b);
    return left.length === right.length && left.every((t, i) => t === right[i]);
  }
}
