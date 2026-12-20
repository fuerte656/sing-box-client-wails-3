import { Service, WritableSignal, inject, signal } from '@angular/core';
import { Events } from '@wailsio/runtime';
import { CoreBinaryBackend } from './host/backend';
import { NativeService } from './native.service';

export interface LatestRelease {
  version: string;
  publishedAt: string;
  htmlUrl: string;
  assetName: string;
  downloadUrl: string;
}

/** The fields of a GitHub release (REST API) that are used here. */
interface GithubRelease {
  tag_name: string;
  published_at: string;
  html_url: string;
  assets: GithubAsset[];
}

interface GithubAsset {
  name: string;
  browser_download_url: string;
}

/** A version split into its numeric parts and prerelease suffix. */
interface ParsedVersion {
  parts: number[];
  pre: string;
}

export type CoreUpdateStage = 'idle' | 'checking' | 'downloading' | 'extracting' | 'installing';

const RELEASES_API: string = 'https://api.github.com/repos/SagerNet/sing-box/releases/latest';

/** Manages the sing-box binary that lives in the app data folder (data/core), through the backend. */
@Service()
export class CoreBinaryService {
  private readonly nativeService: NativeService = inject(NativeService);

  /** Installed core version, e.g. "1.14.4"; null when the binary is missing. */
  readonly version: WritableSignal<string | null> = signal<string | null>(null);
  /** Native path of the binary, shown in Settings. */
  readonly binaryPath: WritableSignal<string> = signal('');
  readonly stage: WritableSignal<CoreUpdateStage> = signal<CoreUpdateStage>('idle');

  constructor() {
    Events.On('core:install-stage', (event) => this.stage.set(event.data as CoreUpdateStage));
  }

  coreDir(): Promise<string> {
    return CoreBinaryBackend.CoreDir();
  }

  /** Native path of the sing-box executable (it may not exist yet). */
  binary(): Promise<string> {
    return CoreBinaryBackend.BinaryPath();
  }

  async refresh(): Promise<string | null> {
    if (!this.nativeService.available) return null;
    this.binaryPath.set(await CoreBinaryBackend.BinaryPath());
    const version: string | null = (await CoreBinaryBackend.Version()) || null;
    this.version.set(version);
    return version;
  }

  /** Runs `sing-box check` on a configuration; resolves to null when valid, else the error output. */
  async check(content: string): Promise<string | null> {
    return (await CoreBinaryBackend.Check(content)) || null;
  }

  /** Runs `sing-box schema`; the JSON Schema of the installed binary (sing-box 1.14+). */
  async schema(): Promise<string> {
    return CoreBinaryBackend.Schema();
  }

  /** Latest production release; GitHub's /releases/latest never returns prereleases. */
  async latestRelease(): Promise<LatestRelease> {
    this.stage.set('checking');
    try {
      const response: Response = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
      if (!response.ok) {
        throw new Error(`GitHub API returned ${response.status} ${response.statusText}`);
      }
      const release: GithubRelease = await response.json();
      const version: string = String(release.tag_name).replace(/^v/, '');
      const assetName: string = await CoreBinaryBackend.ReleaseAssetName(version);
      const asset: GithubAsset | undefined = release.assets.find((a) => a.name === assetName);
      if (!asset) throw new Error(`Release ${version} has no ${assetName}`);
      return {
        version,
        publishedAt: release.published_at,
        htmlUrl: release.html_url,
        assetName,
        downloadUrl: asset.browser_download_url,
      };
    } finally {
      this.stage.set('idle');
    }
  }

  /**
   * Downloads and installs a release into data/core. The caller must stop a running
   * service first, since Windows keeps the binary locked while it runs.
   */
  async install(release: LatestRelease): Promise<void> {
    try {
      await CoreBinaryBackend.Install(release.downloadUrl);
    } finally {
      this.stage.set('idle');
    }
    await this.refresh();
  }

  /**
   * Puts the binary saved by the last install back, undoing an update that failed its
   * configuration check; resolves to false when there is no backup.
   */
  async restorePrevious(): Promise<boolean> {
    const restored: boolean = await CoreBinaryBackend.RestorePrevious();
    await this.refresh();
    return restored;
  }
}

/** Compares dotted versions with an optional prerelease suffix; returns >0 when a is newer. */
export function compareVersions(a: string, b: string): number {
  const parse: (v: string) => ParsedVersion = (v: string): ParsedVersion => {
    const [main, pre]: string[] = v.replace(/^v/, '').split('-', 2);
    return { parts: main.split('.').map((n) => parseInt(n, 10) || 0), pre };
  };
  const va: ParsedVersion = parse(a);
  const vb: ParsedVersion = parse(b);
  for (let i: number = 0; i < Math.max(va.parts.length, vb.parts.length); i++) {
    const diff: number = (va.parts[i] ?? 0) - (vb.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (va.pre && !vb.pre) return -1;
  if (!va.pre && vb.pre) return 1;
  return (va.pre ?? '').localeCompare(vb.pre ?? '');
}
