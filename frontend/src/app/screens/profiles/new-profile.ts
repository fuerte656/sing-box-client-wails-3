import { Location } from '@angular/common';
import { Component, computed, inject, input, Signal, InputSignal, signal, WritableSignal, OnInit } from '@angular/core';
import { FormField, form } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatListModule } from '@angular/material/list';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { Router } from '@angular/router';
import { showOpenDialog } from '../../core/host/file-dialogs';
import { clipboard } from '../../core/host/clipboard';
import { CoreBinaryBackend } from '../../core/host/backend';
import {
  Hysteria2TemplateOptions,
  PROFILE_TEMPLATES,
  TemplateKind,
  TemplateOption,
  UTLS_FINGERPRINTS,
  buildTemplate,
} from '../../core/profile-templates';
import { MIN_AUTO_UPDATE_INTERVAL, NewProfileRequest, Profile, ProfileService, ProfileType } from '../../core/profile.service';
import {
  ProtocolType,
  SkeletonCategory,
  protocolTypes,
  skeletonConfig,
} from '../../core/protocol-skeleton';
import { SchemaService } from '../../core/schema.service';
import { Dialogs } from '../../shared/dialogs';

type LocalSource = 'create' | 'import';

/**
 * The wizard's text/number/toggle inputs, as one signal-form model. Toggles and choice widgets
 * bound by hand (mat-select, button-toggle groups, the template list) stay plain signals.
 */
interface NewProfileModel {
  name: string;
  remoteUrl: string;
  autoUpdate: boolean;
  autoUpdateInterval: number;
  hyServer: string;
  hyPort: number;
  hyPassword: string;
  hyUpMbps: string;
  hyDownMbps: string;
  hyObfsPassword: string;
  hyTlsServerName: string;
  hyRealmEnabled: boolean;
  hyRealmUrl: string;
  hyRealmToken: string;
  hyRealmId: string;
  hyStunServers: string;
  hyPortMapping: boolean;
  snellServer: string;
  snellPort: number;
  snellPsk: string;
  nbSetupKey: string;
  nbManagementUrl: string;
  nbHostname: string;
  nbExitNode: string;
  tcPrivateKey: string;
  tcServerPublicKey: string;
  tcPsk: string;
  tcDiscoKey: string;
}

function emptyModel(): NewProfileModel {
  return {
    name: '',
    remoteUrl: '',
    autoUpdate: true,
    autoUpdateInterval: 60,
    hyServer: '',
    hyPort: 443,
    hyPassword: '',
    hyUpMbps: '',
    hyDownMbps: '',
    hyObfsPassword: '',
    hyTlsServerName: '',
    hyRealmEnabled: false,
    hyRealmUrl: '',
    hyRealmToken: '',
    hyRealmId: '',
    hyStunServers: '',
    hyPortMapping: false,
    snellServer: '',
    snellPort: 6000,
    snellPsk: '',
    nbSetupKey: '',
    nbManagementUrl: '',
    nbHostname: '',
    nbExitNode: '',
    tcPrivateKey: '',
    tcServerPublicKey: '',
    tcPsk: '',
    tcDiscoKey: '',
  };
}

@Component({
  selector: 'app-new-profile',
  imports: [
    FormField,
    MatButtonModule,
    MatButtonToggleModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatListModule,
    MatProgressBarModule,
    MatSelectModule,
    MatSlideToggleModule,
  ],
  templateUrl: './new-profile.html',
  styleUrl: './profile-form.scss',
})
export class NewProfile implements OnInit {
  private readonly profileService: ProfileService = inject(ProfileService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  private readonly router: Router = inject(Router);
  private readonly location: Location = inject(Location);

  /**
   * Optional query parameters, used by "Import link from clipboard". The aliases differ from the
   * property names because "type", "url" and "name" are already members of this component.
   */
  /* eslint-disable @angular-eslint/no-input-rename -- route query parameters keep their URL names */
  readonly typeParam: InputSignal<string | undefined> = input<string | undefined>(undefined, { alias: 'type' });
  readonly urlParam: InputSignal<string | undefined> = input<string | undefined>(undefined, { alias: 'url' });
  readonly nameParam: InputSignal<string | undefined> = input<string | undefined>(undefined, { alias: 'name' });
  /* eslint-enable @angular-eslint/no-input-rename */

  readonly minInterval: number = MIN_AUTO_UPDATE_INTERVAL;
  private readonly model = signal<NewProfileModel>(emptyModel());
  readonly form = form(this.model);
  /** Patch one model field (route parameters and the file browser fill these in). */
  private set<K extends keyof NewProfileModel>(key: K, value: NewProfileModel[K]): void {
    this.model.update((m) => ({ ...m, [key]: value }));
  }
  readonly name: Signal<string> = computed(() => this.model().name);
  readonly type: WritableSignal<ProfileType> = signal<ProfileType>('local');
  readonly source: WritableSignal<LocalSource> = signal<LocalSource>('create');
  readonly importPath: WritableSignal<string> = signal('');
  readonly remoteUrl: Signal<string> = computed(() => this.model().remoteUrl);
  readonly autoUpdate: Signal<boolean> = computed(() => this.model().autoUpdate);
  readonly autoUpdateInterval: Signal<number> = computed(() => this.model().autoUpdateInterval);
  readonly creating: WritableSignal<boolean> = signal(false);

  /** Configuration templates for new local profiles; NetBird/Tailcat join when the installed
   * core's schema declares those types (sing-box 1.15+). */
  readonly templates: Signal<TemplateOption[]> = computed<TemplateOption[]>(() => {
    const declared: Set<string> = new Set<string>(this.protocolTypes().map((t) => `${t.category}/${t.type}`));
    return PROFILE_TEMPLATES.filter(
      (t) =>
        (t.kind !== 'netbird' || declared.has('endpoints/netbird')) &&
        (t.kind !== 'tailcat' || declared.has('outbounds/tailcat')),
    );
  });
  readonly template: WritableSignal<TemplateKind> = signal<TemplateKind>('blank');

  // Protocol skeletons: every type the installed core's schema declares (sing-box 1.14+), so
  // new protocols (1.15's netbird, tailcat, ikev2, …) need no hand-written wizard. Selecting
  // one overrides the template above when the profile is created.
  private readonly schemaService: SchemaService = inject(SchemaService);
  private schema: Record<string, unknown> | null = null;
  readonly protocolTypes: WritableSignal<ProtocolType[]> = signal<ProtocolType[]>([]);
  readonly protocolCategory: WritableSignal<SkeletonCategory> = signal<SkeletonCategory>('outbounds');
  readonly protocolType: WritableSignal<string> = signal('');
  readonly protocolTypesForCategory: Signal<ProtocolType[]> = computed(() =>
    this.protocolTypes().filter((t) => t.category === this.protocolCategory()),
  );

  // Hysteria2 template wizard (only the required fields; everything else stays optional).
  readonly hyServer: Signal<string> = computed(() => this.model().hyServer);
  readonly hyPort: Signal<number> = computed(() => this.model().hyPort);
  readonly hyPassword: Signal<string> = computed(() => this.model().hyPassword);
  readonly hyUpMbps: Signal<string> = computed(() => this.model().hyUpMbps);
  readonly hyDownMbps: Signal<string> = computed(() => this.model().hyDownMbps);
  readonly hyBbrProfile: WritableSignal<'standard' | 'conservative' | 'aggressive'> = signal('standard');
  readonly hyObfs: WritableSignal<'none' | 'salamander' | 'gecko'> = signal('none');
  readonly hyObfsPassword: Signal<string> = computed(() => this.model().hyObfsPassword);
  readonly hyTlsServerName: Signal<string> = computed(() => this.model().hyTlsServerName);
  readonly hyUtls: WritableSignal<string> = signal('');
  readonly fingerprints: string[] = UTLS_FINGERPRINTS;
  // NAT traversal (realm).
  readonly hyRealmEnabled: Signal<boolean> = computed(() => this.model().hyRealmEnabled);
  readonly hyRealmUrl: Signal<string> = computed(() => this.model().hyRealmUrl);
  readonly hyRealmToken: Signal<string> = computed(() => this.model().hyRealmToken);
  readonly hyRealmId: Signal<string> = computed(() => this.model().hyRealmId);
  readonly hyStunServers: Signal<string> = computed(() => this.model().hyStunServers);
  readonly hyIpVersion: WritableSignal<'dual' | 'ipv4' | 'ipv6'> = signal('dual');
  readonly hyPortMapping: Signal<boolean> = computed(() => this.model().hyPortMapping);

  // Snell template.
  readonly snellServer: Signal<string> = computed(() => this.model().snellServer);
  readonly snellPort: Signal<number> = computed(() => this.model().snellPort);
  readonly snellPsk: Signal<string> = computed(() => this.model().snellPsk);

  // NetBird template (sing-box 1.15+).
  readonly nbSetupKey: Signal<string> = computed(() => this.model().nbSetupKey);
  readonly nbManagementUrl: Signal<string> = computed(() => this.model().nbManagementUrl);
  readonly nbHostname: Signal<string> = computed(() => this.model().nbHostname);
  readonly nbExitNode: Signal<string> = computed(() => this.model().nbExitNode);

  // Tailcat template (sing-box 1.15+).
  readonly tcPrivateKey: Signal<string> = computed(() => this.model().tcPrivateKey);
  readonly tcServerPublicKey: Signal<string> = computed(() => this.model().tcServerPublicKey);
  readonly tcPsk: Signal<string> = computed(() => this.model().tcPsk);
  readonly tcDiscoKey: Signal<string> = computed(() => this.model().tcDiscoKey);
  readonly generatingKey: WritableSignal<boolean> = signal(false);

  readonly valid: Signal<boolean> = computed(() => {
    if (!this.name().trim()) return false;
    if (this.type() === 'remote') {
      return /^https?:\/\/\S+$/i.test(this.remoteUrl().trim()) && this.autoUpdateInterval() >= this.minInterval;
    }
    return this.source() === 'create' || !!this.importPath();
  });

  ngOnInit(): void {
    if (this.typeParam() === 'remote') this.type.set('remote');
    if (this.urlParam()) this.set('remoteUrl', this.urlParam()!);
    if (this.nameParam()) this.set('name', this.nameParam()!);
    void this.schemaService.schema().then((schema) => {
      this.schema = schema;
      this.protocolTypes.set(protocolTypes(schema));
    });
  }

  async browse(): Promise<void> {
    const [file]: string[] = await showOpenDialog('Select configuration', {
      filters: [{ name: 'sing-box configuration', extensions: ['json', 'jsonc'] }],
    });
    if (!file) return;
    this.importPath.set(file);
    if (!this.name().trim()) {
      this.set('name', file.replace(/\\/g, '/').split('/').pop()!.replace(/\.jsonc?$/i, ''));
    }
  }

  async create(): Promise<void> {
    if (!this.valid()) return;
    this.creating.set(true);
    try {
      const remote: boolean = this.type() === 'remote';
      const request: NewProfileRequest = {
        name: this.name(),
        type: this.type(),
        importPath: !remote && this.source() === 'import' ? this.importPath() : undefined,
        remoteUrl: remote ? this.remoteUrl() : undefined,
        autoUpdate: this.autoUpdate(),
        autoUpdateInterval: this.autoUpdateInterval(),
      };
      if (this.template() === 'hysteria2' && !remote && this.source() === 'create') {
        request.content = buildTemplate('hysteria2', { hysteria2: this.hysteria2Options() });
      } else if (this.template() === 'snell' && !remote && this.source() === 'create') {
        request.content = buildTemplate('snell', {
          snell: {
            server: this.snellServer(),
            serverPort: this.snellPort(),
            psk: this.snellPsk(),
          },
        });
      } else if (this.template() === 'netbird' && !remote && this.source() === 'create') {
        request.content = buildTemplate('netbird', {
          netbird: {
            setupKey: this.nbSetupKey(),
            managementUrl: this.nbManagementUrl(),
            hostname: this.nbHostname(),
            exitNode: this.nbExitNode(),
          },
        });
      } else if (this.template() === 'tailcat' && !remote && this.source() === 'create') {
        request.content = buildTemplate('tailcat', {
          tailcat: {
            privateKey: this.tcPrivateKey(),
            serverPublicKey: this.tcServerPublicKey(),
            preSharedKey: this.tcPsk(),
            serverDiscoKey: this.tcDiscoKey(),
          },
        });
      }
      // A chosen protocol skeleton overrides the template: it is the explicit pick.
      if (this.protocolType() && !remote && this.source() === 'create' && this.schema) {
        request.content = skeletonConfig(this.schema, this.protocolCategory(), this.protocolType());
      }
      const profile: Profile = await this.profileService.create(request);
      // A brand-new local profile goes straight to the editor.
      if (!remote && this.source() === 'create') {
        await this.router.navigate(['/profiles', profile.id, 'content'], { replaceUrl: true });
      } else {
        await this.router.navigateByUrl('/dashboard', { replaceUrl: true });
      }
    } catch (e) {
      await this.dialogs.error('Failed to create profile', e);
    } finally {
      this.creating.set(false);
    }
  }

  private hysteria2Options(): Hysteria2TemplateOptions {
    return {
      server: this.hyServer(),
      serverPort: this.hyPort(),
      password: this.hyPassword(),
      upMbps: this.hyUpMbps(),
      downMbps: this.hyDownMbps(),
      bbrProfile: this.hyBbrProfile(),
      obfs: this.hyObfs(),
      obfsPassword: this.hyObfsPassword(),
      tlsServerName: this.hyTlsServerName(),
      utlsFingerprint: this.hyUtls() || undefined,
      realmServerUrl: this.hyRealmEnabled() ? this.hyRealmUrl() : undefined,
      realmToken: this.hyRealmEnabled() ? this.hyRealmToken() : undefined,
      realmId: this.hyRealmEnabled() ? this.hyRealmId() : undefined,
      stunServers: this.hyStunServers()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      realmIpVersion: this.hyIpVersion(),
      portMapping: this.hyPortMapping(),
    };
  }

  /** Mints a Tailcat identity with the installed core (`sing-box generate tailcat-keypair`);
   * the private key lands in the wizard, the public one is what peers need. */
  async generateTailcatKey(): Promise<void> {
    this.generatingKey.set(true);
    try {
      const keypair = await CoreBinaryBackend.GenerateTailcatKeypair();
      if (!keypair) return;
      this.set('tcPrivateKey', keypair.privateKey);
      await this.dialogs.toastAction(
        'Tailcat key pair generated',
        'Copy public key',
        8000,
      ).then(async (copied) => {
        if (copied) await clipboard.writeText(`PublicKey: ${keypair.publicKey}`);
      });
    } catch (e) {
      await this.dialogs.error('Failed to generate a Tailcat key pair', e);
    } finally {
      this.generatingKey.set(false);
    }
  }

  back(): void {
    this.location.back();
  }
}
