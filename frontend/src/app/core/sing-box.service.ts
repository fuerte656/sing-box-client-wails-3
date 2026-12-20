import { Service, WritableSignal, inject, signal } from '@angular/core';
import { Events } from '@wailsio/runtime';
import { Subject } from 'rxjs';
import { errorMessage } from '../shared/errors';
import { ClashApiService, ClashEndpoint } from './clash-api.service';
import { CoreBinaryService, compareVersions } from './core-binary.service';
import { DaemonEndpoint, DaemonService } from './daemon/daemon.service';
import { CoreBackend, SystemBackend } from './host/backend';
import { parseConfig } from './json';
import { LogService } from './log.service';
import { NativeService } from './native.service';
import { PlatformService, TunPrivilegeResult } from './platform/platform.service';
import { Profile, ProfileService } from './profile.service';
import { SettingsService } from './settings.service';

export type ServiceStatus = 'stopped' | 'starting' | 'started' | 'stopping';

export type AlertType =
  | 'coreMissing'
  | 'emptyConfiguration'
  | 'invalidConfiguration'
  | 'needElevation'
  | 'startService'
  | 'unexpectedExit';

export interface ServiceAlert {
  type: AlertType;
  message?: string;
}

export interface SystemProxyStatus {
  available: boolean;
  enabled: boolean;
}

const START_TIMEOUT: number = 30_000;
const STOP_TIMEOUT: number = 5_000;
const SYSTEM_PROXY_INBOUNDS = new Set<string>(['mixed', 'http']);
/** First sing-box release with the `api` service (daemon.StartedService over gRPC/gRPC-Web). */
const API_SERVICE_MIN_VERSION: string = '1.14.0-alpha';
const API_SERVICE_TAG: string = 'sing-box-client-api';
/**
 * First sing-box release that removed the ccm and ocm services (sing-box 1.14.10 release notes);
 * configurations using them must move to ADE.
 */
const REMOVED_SERVICES_MIN_VERSION: string = '1.14.10';
const REMOVED_SERVICES = new Set<string>(['ccm', 'ocm']);

/**
 * Runs sing-box through the Go backend (CoreService), which owns the process: the desktop
 * counterpart of SFA's BoxService. This side prepares the configuration and tracks the status.
 */
@Service()
export class SingBoxService {
  private readonly nativeService: NativeService = inject(NativeService);
  private readonly platformService: PlatformService = inject(PlatformService);
  private readonly coreBinaryService: CoreBinaryService = inject(CoreBinaryService);
  private readonly profileService: ProfileService = inject(ProfileService);
  private readonly settingsService: SettingsService = inject(SettingsService);
  private readonly clashApiService: ClashApiService = inject(ClashApiService);
  private readonly logService: LogService = inject(LogService);
  private readonly daemonService: DaemonService = inject(DaemonService);

  readonly status: WritableSignal<ServiceStatus> = signal<ServiceStatus>('stopped');
  readonly systemProxy: WritableSignal<SystemProxyStatus> = signal<SystemProxyStatus>({ available: false, enabled: false });
  /** Outbound tags in configuration order, used to order groups like SFA does. */
  readonly outboundOrder: WritableSignal<string[]> = signal<string[]>([]);
  readonly alerts: Subject<ServiceAlert> = new Subject<ServiceAlert>();

  /** PID of the running sing-box, or null. */
  private corePid: number | null = null;
  private exitWaiters: (() => void)[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor() {
    Events.On('core:output', (event) => this.logService.append(event.data));
    Events.On('core:exit', (event) => this.onExit(event.data));
    this.profileService.contentChanged.subscribe((id) => {
      if (id === this.profileService.selectedId() && this.status() === 'started') {
        void this.restart();
      }
    });
  }

  start(): Promise<void> {
    return this.enqueue(() => this.doStart());
  }

  stop(): Promise<void> {
    return this.enqueue(() => this.doStop());
  }

  restart(): Promise<void> {
    return this.enqueue(async () => {
      await this.doStop();
      await this.doStart();
    });
  }

  toggle(): Promise<void> {
    return this.status() === 'stopped' ? this.start() : this.stop();
  }

  async setSystemProxyEnabled(enabled: boolean): Promise<void> {
    await this.settingsService.update({ systemProxyEnabled: enabled });
    if (this.status() === 'started') await this.restart();
  }

  /**
   * Obtains TUN privileges the platform's way. On `granted` the service is started again;
   * on `relaunch` an elevated copy is starting and the caller should quit this one.
   */
  async acquireTunPrivileges(): Promise<TunPrivilegeResult> {
    const result: TunPrivilegeResult = await this.platformService.acquireTunPrivileges();
    if (result === 'granted') await this.start();
    return result;
  }

  /** Serialises start/stop so rapid clicks cannot interleave process management. */
  private enqueue(task: () => Promise<void>): Promise<void> {
    const next: Promise<void> = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private alert(type: AlertType, message?: string): void {
    this.alerts.next({ type, message });
  }

  private async doStart(): Promise<void> {
    if (this.status() !== 'stopped') return;
    this.status.set('starting');
    try {
      if (!(await this.coreBinaryService.refresh())) {
        this.fail('coreMissing');
        return;
      }
      const profile: Profile | null = this.profileService.selected();
      if (!profile) {
        this.fail('emptyConfiguration');
        return;
      }
      const content: string = await this.profileService.readContent(profile.id);
      if (!content.trim()) {
        this.fail('emptyConfiguration');
        return;
      }
      let config: Record<string, any>;
      try {
        config = parseConfig(content);
      } catch (e) {
        this.fail('invalidConfiguration', errorMessage(e));
        return;
      }
      // sing-box 1.14.10 removed the ccm/ocm services: fail with the reason instead of letting
      // the core die on startup.
      const removed: string = this.removedServiceType(config);
      if (removed) {
        this.fail(
          'invalidConfiguration',
          `sing-box ${this.coreBinaryService.version()} removed the "${removed}" service; migrate to ADE before starting.`,
        );
        return;
      }

      const endpoint: ClashEndpoint = this.applyOverrides(config);
      const daemonEndpoint: DaemonEndpoint | null = this.applyApiService(config);
      const needsTun: boolean = (config['inbounds'] ?? []).some((i: { type?: string }) => i.type === 'tun');
      if (needsTun && !(await this.platformService.hasTunPrivileges())) {
        this.fail('needElevation', this.platformService.tunPrivilegeHint);
        return;
      }

      const workDir: string = await this.nativeService.path('work');
      await this.nativeService.ensureDir(workDir);
      const configPath: string = `${workDir}/config.json`;
      await this.nativeService.writeJson(configPath, config);

      this.logService.clear();
      this.clashApiService.resetHistory();
      this.logService.system(`Starting profile "${profile.name}" with sing-box ${this.coreBinaryService.version()}`);
      this.corePid = await CoreBackend.Start(configPath, workDir);

      if (!(await this.waitUntilReady(endpoint))) {
        if (this.corePid) {
          await this.terminate();
          this.fail('startService', this.logService.lastErrors() || 'sing-box did not start in time');
        } else {
          this.fail('startService', this.logService.lastErrors() || 'sing-box exited during startup');
        }
        return;
      }
      this.clashApiService.connect(endpoint);
      if (daemonEndpoint) this.daemonService.connect(daemonEndpoint);
      this.status.set('started');
    } catch (e) {
      await this.terminate();
      this.fail('startService', errorMessage(e));
    }
  }

  private async doStop(): Promise<void> {
    if (this.status() === 'stopped') return;
    this.status.set('stopping');
    this.clashApiService.disconnect();
    this.daemonService.disconnect();
    await this.terminate();
    this.status.set('stopped');
  }

  private fail(type: AlertType, message?: string): void {
    this.status.set('stopped');
    this.alert(type, message);
  }

  /**
   * Same idea as SFA's OverrideOptions: the client owns the Clash API endpoint and the system
   * proxy switch; everything else in the profile is left as is.
   */
  private applyOverrides(config: Record<string, any>): ClashEndpoint {
    const experimental: Record<string, any> = (config['experimental'] ??= {});
    const clashApi: Record<string, any> = (experimental['clash_api'] ??= {});
    if (!clashApi['external_controller']) {
      clashApi['external_controller'] = `127.0.0.1:${this.settingsService.get('clashApiPort')}`;
      clashApi['secret'] = crypto.randomUUID();
    }
    const [host, port]: [string, string] = splitHostPort(String(clashApi['external_controller']));
    const connectHost: string = !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;

    const enabled: boolean = this.settingsService.get('systemProxyEnabled');
    let available: boolean = false;
    for (const inbound of config['inbounds'] ?? []) {
      if (SYSTEM_PROXY_INBOUNDS.has(inbound.type) && inbound['set_system_proxy']) {
        available = true;
        inbound['set_system_proxy'] = enabled;
      }
    }
    this.systemProxy.set({ available, enabled: available && enabled });
    this.outboundOrder.set(
      [...(config['outbounds'] ?? []), ...(config['endpoints'] ?? [])].map((o: { tag?: string }) => o.tag ?? ''),
    );

    return {
      baseUrl: `http://${connectHost.includes(':') ? `[${connectHost}]` : connectHost}:${port}`,
      secret: clashApi['secret'] ?? '',
    };
  }

  /**
   * Adds sing-box's API service (used by the Tools screens) on loopback with a fresh secret.
   * A profile that already declares an `api` service keeps it and the client connects to that.
   */
  private applyApiService(config: Record<string, any>): DaemonEndpoint | null {
    const version: string | null = this.coreBinaryService.version();
    if (!version || compareVersions(version, API_SERVICE_MIN_VERSION) < 0) return null;
    const services: Record<string, any>[] = (config['services'] ??= []);
    let service: Record<string, any> | undefined = services.find((s) => s['type'] === 'api');
    if (!service) {
      service = {
        type: 'api',
        tag: API_SERVICE_TAG,
        listen: '127.0.0.1',
        listen_port: this.settingsService.get('apiServicePort'),
        secret: crypto.randomUUID(),
      };
      services.push(service);
    }
    const listen: string = String(service['listen'] ?? '127.0.0.1');
    const host: string = !listen || listen === '0.0.0.0' || listen === '::' ? '127.0.0.1' : listen;
    return {
      baseUrl: `http://${host.includes(':') ? `[${host}]` : host}:${service['listen_port']}`,
      secret: service['secret'] ?? '',
    };
  }

  /** The type of a service the installed sing-box removed, or '' when the config declares none. */
  private removedServiceType(config: Record<string, any>): string {
    const version: string | null = this.coreBinaryService.version();
    if (!version || compareVersions(version, REMOVED_SERVICES_MIN_VERSION) < 0) return '';
    const services: any[] = Array.isArray(config['services']) ? config['services'] : [];
    for (const service of services) {
      if (service && REMOVED_SERVICES.has(String(service['type']))) return String(service['type']);
    }
    return '';
  }

  private async waitUntilReady(endpoint: ClashEndpoint): Promise<boolean> {
    const deadline: number = Date.now() + START_TIMEOUT;
    while (this.corePid && Date.now() < deadline) {
      if (await this.clashApiService.ping(endpoint)) return true;
      await delay(300);
    }
    return false;
  }

  /** Last resort when quitting hangs: kills sing-box, bypassing the task queue. */
  async kill(): Promise<void> {
    if (this.corePid) await CoreBackend.Kill().catch(() => undefined);
  }

  /**
   * Graceful stop first (so sing-box restores the system proxy), then a forced kill; the backend
   * does both and logs the stop to events.log.
   */
  private async terminate(): Promise<void> {
    if (!this.corePid) return;
    const exited: Promise<boolean> = this.waitForExit(STOP_TIMEOUT + 7000);
    void SystemBackend.LogEvent(`stop: sing-box ${this.corePid}`).catch(() => undefined);
    const graceful: boolean = await CoreBackend.Stop(STOP_TIMEOUT).catch(() => false);
    if (!graceful) this.logService.system('sing-box did not stop gracefully, killed it', 'warn');
    await exited;
    this.corePid = null;
  }

  private waitForExit(timeout: number): Promise<boolean> {
    if (!this.corePid) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer: number = setTimeout(() => {
        this.exitWaiters = this.exitWaiters.filter((w) => w !== done);
        resolve(false);
      }, timeout);
      const done: () => void = () => {
        clearTimeout(timer);
        resolve(true);
      };
      this.exitWaiters.push(done);
    });
  }

  private onExit(code: number): void {
    this.logService.flush();
    this.logService.system(`sing-box exited with code ${code}`, code === 0 ? 'info' : 'error');
    this.corePid = null;
    const waiters: (() => void)[] = this.exitWaiters;
    this.exitWaiters = [];
    waiters.forEach((w) => w());
    if (this.status() === 'started') {
      // Crashed or killed externally, not stopped by us.
      this.clashApiService.disconnect();
      this.daemonService.disconnect();
      this.fail('unexpectedExit', this.logService.lastErrors() || `Exit code ${code}`);
    }
  }
}

function splitHostPort(address: string): [string, string] {
  const index: number = address.lastIndexOf(':');
  if (index < 0) return [address, '9090'];
  return [address.slice(0, index).replace(/^\[|\]$/g, ''), address.slice(index + 1)];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
