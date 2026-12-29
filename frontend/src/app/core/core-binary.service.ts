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
  /** SHA-256 of the asset ("sha256:..." as GitHub reports it), empty when the API omits it. */
  sha256: string;
  /** True for beta/alpha/rc releases (the prerelease channel). */
  prerelease: boolean;
}

/** The fields of a GitHub release (REST API) that are used here. */
interface GithubRelease {
  tag_name: string;
  published_at: string;
  html_url: string;
  assets: GithubAsset[];
  draft?: boolean;
  prerelease?: boolean;
}

interface GithubAsset {
  name: string;
  browser_download_url: string;
  digest?: string;
}

/** A version split into its numeric parts and prerelease suffix. */
interface ParsedVersion {
  parts: number[];
  pre: string;
}

export type CoreUpdateStage = 'idle' | 'checking' | 'downloading' | 'extracting' | 'installing';

const RELEASES_API: string = 'https://api.github.com/repos/SagerNet/sing-box/releases/latest';
/** The release list, for the opt-in prerelease channel (/releases/latest never returns them). */
const RELEASES_LIST_API: string = 'https://api.github.com/repos/SagerNet/sing-box/releases?per_page=15';
/** Where the last successful release check is kept, so a rate-limited one can still answer. */
const RELEASE_CACHE_KEY: string = 'singbox.latestRelease';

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

  /**
   * Latest release: the newest production one, or — with includePrereleases — the newest of
   * every channel (betas included). GitHub's API is rate-limited (60 calls/hour per IP without
   * a token), so concurrent checks share one request per channel and a failed one falls back to
   * the last successful result kept in localStorage for that same channel.
   */
  latestRelease(includePrereleases: boolean = false): Promise<LatestRelease> {
    let request: Promise<LatestRelease> | undefined = releaseRequests.get(includePrereleases);
    if (!request) {
      request = this.fetchLatestRelease(includePrereleases).finally(() => {
        releaseRequests.delete(includePrereleases);
      });
      releaseRequests.set(includePrereleases, request);
    }
    return request;
  }

  private async fetchLatestRelease(includePrereleases: boolean): Promise<LatestRelease> {
    this.stage.set('checking');
    try {
      const response: Response = await fetch(includePrereleases ? RELEASES_LIST_API : RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!response.ok) {
        const stale: LatestRelease | null = readCachedRelease(includePrereleases);
        if (stale && (response.status === 403 || response.status === 429)) {
          // Rate-limited: answer with the last successful check instead of failing the update.
          console.warn(`GitHub API returned ${response.status}, using the cached release check`);
          return stale;
        }
        if (response.status === 403 || response.status === 429) {
          throw new Error('GitHub is rate-limiting update checks (60 per hour without a token); try again later.');
        }
        throw new Error(`GitHub API returned ${response.status} ${response.statusText}`);
      }
      const data: unknown = await response.json();
      // The list endpoint answers newest-first; the first non-draft entry is the newest release
      // of whichever channels it spans. /releases/latest is already a single object.
      const release: GithubRelease = includePrereleases ? newestRelease(data) : (data as GithubRelease);
      const version: string = String(release.tag_name).replace(/^v/, '');
      const assetName: string = await CoreBinaryBackend.ReleaseAssetName(version);
      const asset: GithubAsset | undefined = release.assets.find((a) => a.name === assetName);
      if (!asset) throw new Error(`Release ${version} has no ${assetName}`);
      const latest: LatestRelease = {
        version,
        publishedAt: release.published_at,
        htmlUrl: release.html_url,
        assetName,
        downloadUrl: asset.browser_download_url,
        sha256: asset.digest ?? '',
        prerelease: release.prerelease === true,
      };
      writeCachedRelease(includePrereleases, latest);
      return latest;
    } finally {
      this.stage.set('idle');
    }
  }

  /**
   * Downloads and installs a release into data/core. The caller must stop a running
   * service first, since Windows keeps the binary locked while it runs. The download is
   * verified against the release's checksum when the API reported one.
   */
  async install(release: LatestRelease): Promise<void> {
    try {
      await CoreBinaryBackend.Install(release.downloadUrl, release.sha256);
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

/** In-flight release checks, one per channel, shared by callers (GitHub's API is rate-limited). */
const releaseRequests: Map<boolean, Promise<LatestRelease>> = new Map<boolean, Promise<LatestRelease>>();

/** The last successful check per channel, so a rate-limited one can still answer. */
interface CachedRelease {
  prerelease: boolean;
  release: LatestRelease;
}

function readCachedRelease(channel: boolean): LatestRelease | null {
  try {
    const stored: string | null = localStorage.getItem(RELEASE_CACHE_KEY);
    if (!stored) return null;
    const cached: CachedRelease = JSON.parse(stored) as CachedRelease;
    // Entries from before the channel field, or of the other channel, do not count.
    return cached.prerelease === channel ? cached.release : null;
  } catch {
    return null;
  }
}

function writeCachedRelease(channel: boolean, release: LatestRelease): void {
  try {
    localStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify({ prerelease: channel, release } satisfies CachedRelease));
  } catch {
    // Storage full or unavailable; the check still worked this time.
  }
}

/** The newest non-draft entry of GitHub's release list (it arrives newest-first). */
function newestRelease(data: unknown): GithubRelease {
  const releases: GithubRelease[] = Array.isArray(data) ? (data as GithubRelease[]) : [];
  const release: GithubRelease | undefined = releases.find((r) => r && r.draft !== true && r.tag_name);
  if (!release) throw new Error('GitHub returned no releases');
  return release;
}

/**
 * Compares dotted versions with an optional prerelease suffix, following semver §11: a
 * prerelease ranks below its release, identifiers compare left to right, numeric identifiers
 * numerically and below alphanumeric ones ("1.14.0-alpha9" < "1.14.0-alpha10").
 * Returns >0 when a is newer.
 */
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
  // A version without a prerelease is newer than one with it; two without are equal.
  if (!va.pre && !vb.pre) return 0;
  if (!va.pre) return 1;
  if (!vb.pre) return -1;
  const left: string[] = va.pre.split('.');
  const right: string[] = vb.pre.split('.');
  for (let i: number = 0; i < Math.max(left.length, right.length); i++) {
    // A shorter run of identifiers ranks lower when everything shared is equal.
    if (left[i] === undefined) return -1;
    if (right[i] === undefined) return 1;
    const leftNumeric: boolean = /^\d+$/.test(left[i]);
    const rightNumeric: boolean = /^\d+$/.test(right[i]);
    if (leftNumeric && rightNumeric) {
      const diff: number = parseInt(left[i], 10) - parseInt(right[i], 10);
      if (diff !== 0) return diff;
      continue;
    }
    // Numeric identifiers always rank below alphanumeric ones.
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    const order: number = left[i] < right[i] ? -1 : left[i] > right[i] ? 1 : 0;
    if (order !== 0) return order;
  }
  return 0;
}
