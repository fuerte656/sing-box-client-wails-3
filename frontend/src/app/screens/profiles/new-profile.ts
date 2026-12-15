import { Location } from '@angular/common';
import { Component, computed, inject, input, Signal, InputSignal, signal, WritableSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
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
import {
  Hysteria2TemplateOptions,
  PROFILE_TEMPLATES,
  TemplateKind,
  UTLS_FINGERPRINTS,
  buildTemplate,
} from '../../core/profile-templates';
import { MIN_AUTO_UPDATE_INTERVAL, NewProfileRequest, Profile, ProfileService, ProfileType } from '../../core/profile.service';
import { Dialogs } from '../../shared/dialogs';

type LocalSource = 'create' | 'import';

@Component({
  selector: 'app-new-profile',
  imports: [
    FormsModule,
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
export class NewProfile {
  private readonly profileService: ProfileService = inject(ProfileService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  private readonly router: Router = inject(Router);
  private readonly location: Location = inject(Location);

  /** Optional query parameters, used by "Import link from clipboard". */
  readonly typeParam: InputSignal<string | undefined> = input<string | undefined>(undefined, { alias: 'type' });
  readonly urlParam: InputSignal<string | undefined> = input<string | undefined>(undefined, { alias: 'url' });
  readonly nameParam: InputSignal<string | undefined> = input<string | undefined>(undefined, { alias: 'name' });

  readonly minInterval: number = MIN_AUTO_UPDATE_INTERVAL;
  readonly name: WritableSignal<string> = signal('');
  readonly type: WritableSignal<ProfileType> = signal<ProfileType>('local');
  readonly source: WritableSignal<LocalSource> = signal<LocalSource>('create');
  readonly importPath: WritableSignal<string> = signal('');
  readonly remoteUrl: WritableSignal<string> = signal('');
  readonly autoUpdate: WritableSignal<boolean> = signal(true);
  readonly autoUpdateInterval: WritableSignal<number> = signal(60);
  readonly creating: WritableSignal<boolean> = signal(false);

  /** Configuration template for new local profiles. */
  readonly templates = PROFILE_TEMPLATES;
  readonly template: WritableSignal<TemplateKind> = signal<TemplateKind>('blank');

  // Hysteria2 template wizard (only the required fields; everything else stays optional).
  readonly hyServer: WritableSignal<string> = signal('');
  readonly hyPort: WritableSignal<number> = signal(443);
  readonly hyPassword: WritableSignal<string> = signal('');
  readonly hyUpMbps: WritableSignal<string> = signal('');
  readonly hyDownMbps: WritableSignal<string> = signal('');
  readonly hyBbrProfile: WritableSignal<'standard' | 'conservative' | 'aggressive'> = signal('standard');
  readonly hyObfs: WritableSignal<'none' | 'salamander' | 'gecko'> = signal('none');
  readonly hyObfsPassword: WritableSignal<string> = signal('');
  readonly hyTlsServerName: WritableSignal<string> = signal('');
  readonly hyUtls: WritableSignal<string> = signal('');
  readonly fingerprints: string[] = UTLS_FINGERPRINTS;
  // NAT traversal (realm).
  readonly hyRealmEnabled: WritableSignal<boolean> = signal(false);
  readonly hyRealmUrl: WritableSignal<string> = signal('');
  readonly hyRealmToken: WritableSignal<string> = signal('');
  readonly hyRealmId: WritableSignal<string> = signal('');
  readonly hyStunServers: WritableSignal<string> = signal('');
  readonly hyIpVersion: WritableSignal<'dual' | 'ipv4' | 'ipv6'> = signal('dual');
  readonly hyPortMapping: WritableSignal<boolean> = signal(false);

  // Snell template.
  readonly snellServer: WritableSignal<string> = signal('');
  readonly snellPort: WritableSignal<number> = signal(6000);
  readonly snellPsk: WritableSignal<string> = signal('');

  readonly valid: Signal<boolean> = computed(() => {
    if (!this.name().trim()) return false;
    if (this.type() === 'remote') {
      return /^https?:\/\/\S+$/i.test(this.remoteUrl().trim()) && this.autoUpdateInterval() >= this.minInterval;
    }
    return this.source() === 'create' || !!this.importPath();
  });

  ngOnInit(): void {
    if (this.typeParam() === 'remote') this.type.set('remote');
    if (this.urlParam()) this.remoteUrl.set(this.urlParam()!);
    if (this.nameParam()) this.name.set(this.nameParam()!);
  }

  async browse(): Promise<void> {
    const [file]: string[] = await showOpenDialog('Select configuration', {
      filters: [{ name: 'sing-box configuration', extensions: ['json', 'jsonc'] }],
    });
    if (!file) return;
    this.importPath.set(file);
    if (!this.name().trim()) {
      this.name.set(file.replace(/\\/g, '/').split('/').pop()!.replace(/\.jsonc?$/i, ''));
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
        request.content = buildTemplate('hysteria2', this.hysteria2Options());
      } else if (this.template() === 'snell' && !remote && this.source() === 'create') {
        request.content = buildTemplate('snell', undefined, {
          server: this.snellServer(),
          serverPort: this.snellPort(),
          psk: this.snellPsk(),
        });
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

  back(): void {
    this.location.back();
  }
}
