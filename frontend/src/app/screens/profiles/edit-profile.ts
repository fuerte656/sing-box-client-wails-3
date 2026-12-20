import { DatePipe, Location } from '@angular/common';
import { Component, computed, effect, inject, input, Signal, InputSignal, signal, WritableSignal } from '@angular/core';
import { FormField, form } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { RouterLink } from '@angular/router';
import { MIN_AUTO_UPDATE_INTERVAL, Profile, ProfileService } from '../../core/profile.service';
import { Dialogs } from '../../shared/dialogs';

/** The profile's editable fields, as one signal-form model. */
interface EditProfileModel {
  name: string;
  remoteUrl: string;
  autoUpdate: boolean;
  autoUpdateInterval: number;
}

@Component({
  selector: 'app-edit-profile',
  imports: [
    DatePipe,
    FormField,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSlideToggleModule,
  ],
  templateUrl: './edit-profile.html',
  styleUrl: './profile-form.scss',
})
export class EditProfile {
  private readonly profileService: ProfileService = inject(ProfileService);
  private readonly dialogs: Dialogs = inject(Dialogs);
  private readonly location: Location = inject(Location);

  /** Route parameter. */
  readonly id: InputSignal<string> = input.required<string>();

  readonly minInterval: number = MIN_AUTO_UPDATE_INTERVAL;
  readonly profile: Signal<Profile | undefined> = computed(() => this.profileService.get(Number(this.id())));
  private readonly model = signal<EditProfileModel>({ name: '', remoteUrl: '', autoUpdate: true, autoUpdateInterval: 60 });
  readonly form = form(this.model);
  readonly name: Signal<string> = computed(() => this.model().name);
  readonly remoteUrl: Signal<string> = computed(() => this.model().remoteUrl);
  readonly autoUpdate: Signal<boolean> = computed(() => this.model().autoUpdate);
  readonly autoUpdateInterval: Signal<number> = computed(() => this.model().autoUpdateInterval);
  readonly busy: WritableSignal<boolean> = signal(false);

  readonly dirty: Signal<boolean> = computed(() => {
    const p: Profile | undefined = this.profile();
    if (!p) return false;
    return (
      this.name() !== p.name ||
      (p.type === 'remote' &&
        (this.remoteUrl() !== (p.remoteUrl ?? '') ||
          this.autoUpdate() !== !!p.autoUpdate ||
          this.autoUpdateInterval() !== (p.autoUpdateInterval ?? 60)))
    );
  });

  readonly valid: Signal<boolean> = computed(
    () =>
      !!this.name().trim() &&
      (this.profile()?.type !== 'remote' ||
        (/^https?:\/\/\S+$/i.test(this.remoteUrl().trim()) && this.autoUpdateInterval() >= this.minInterval)),
  );

  constructor() {
    // Populate the form once the profile is known (and again if the route id changes).
    let loadedId: number | null = null;
    effect(() => {
      const p: Profile | undefined = this.profile();
      if (!p || p.id === loadedId) return;
      loadedId = p.id;
      this.model.set({
        name: p.name,
        remoteUrl: p.remoteUrl ?? '',
        autoUpdate: !!p.autoUpdate,
        autoUpdateInterval: p.autoUpdateInterval ?? 60,
      });
    });
  }

  async save(): Promise<void> {
    const p: Profile | undefined = this.profile();
    if (!p || !this.valid()) return;
    this.busy.set(true);
    try {
      await this.profileService.edit(p.id, {
        name: this.name().trim(),
        ...(p.type === 'remote'
          ? {
              remoteUrl: this.remoteUrl().trim(),
              autoUpdate: this.autoUpdate(),
              autoUpdateInterval: this.autoUpdateInterval(),
            }
          : {}),
      });
      this.dialogs.toast('Profile saved');
    } catch (e) {
      await this.dialogs.error('Failed to save profile', e);
    } finally {
      this.busy.set(false);
    }
  }

  async updateNow(): Promise<void> {
    const p: Profile | undefined = this.profile();
    if (!p) return;
    if (this.dirty()) await this.save();
    this.busy.set(true);
    try {
      const changed: boolean = await this.profileService.updateRemote(p.id);
      this.dialogs.toast(changed ? 'Profile updated' : 'Profile is up to date');
    } catch (e) {
      await this.dialogs.error('Update failed', e);
    } finally {
      this.busy.set(false);
    }
  }

  async back(): Promise<void> {
    if (this.dirty()) {
      const discard: boolean = await this.dialogs.confirm({
        title: 'Unsaved changes',
        message: 'Discard your changes to this profile?',
        confirm: 'Discard',
        destructive: true,
      });
      if (!discard) return;
    }
    this.location.back();
  }
}
