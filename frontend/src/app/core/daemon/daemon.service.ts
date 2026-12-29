import { Service, Signal, WritableSignal, computed, inject, signal } from '@angular/core';
import { CoreBinaryService } from '../core-binary.service';
import { NativeService } from '../native.service';
import { PlatformService } from '../platform/platform.service';
import { DaemonClient, GrpcStatus, GrpcWebError } from './daemon-client';
import { TailscaleStateService } from './tailscale-state.service';
import { downloadTaildropFile as downloadToFile } from './taildrop-download';
import {
  DeprecatedWarnings,
  NetBirdEndpointStatus,
  NetBirdExitNodeSelection,
  NetBirdPingResponse,
  NetworkQualityTestProgress,
  NetworkQualityTestRequest,
  OpenConnectAuthResponseSubmission,
  OpenConnectAuthChallengeCancel,
  OpenConnectStatusUpdate,
  OpenVPNChallengeSubmission,
  OpenVPNChallengeCancel,
  OpenVPNStatusUpdate,
  STUNTestProgress,
  STUNTestRequest,
  TaildropInbox,
  TaildropSendServerMessage,
  TailscaleEndpointStatus,
  TailscalePingResponse,
  USBIPServerStatusUpdate,
} from './models';

export interface DaemonEndpoint {
  baseUrl: string;
  secret: string;
}

const RESUBSCRIBE_DELAY: number = 2000;
/**
 * sing-box's API service (daemon.StartedService), the same API SFA's Tools screens use.
 * Available with sing-box 1.14+; SingBoxService adds the service to the runtime config.
 */
@Service()
export class DaemonService {
  private readonly nativeService: NativeService = inject(NativeService);
  private readonly platformService: PlatformService = inject(PlatformService);
  private readonly coreBinaryService: CoreBinaryService = inject(CoreBinaryService);
  private readonly tailscaleStateService: TailscaleStateService = inject(TailscaleStateService);

  private client: DaemonClient | null = null;
  private endpoint: DaemonEndpoint | null = null;
  private session: AbortController | null = null;

  readonly connected: WritableSignal<boolean> = signal(false);
  /** Latest Tailscale status of every Tailscale endpoint in the running profile. */
  readonly tailscale: WritableSignal<TailscaleEndpointStatus[]> = signal<TailscaleEndpointStatus[]>([]);
  readonly hasTailscale: Signal<boolean> = computed(() => this.tailscale().length > 0);

  connect(endpoint: DaemonEndpoint): void {
    this.disconnect();
    this.endpoint = endpoint;
    this.client = new DaemonClient(endpoint.baseUrl, endpoint.secret);
    this.session = new AbortController();
    this.connected.set(true);
    void this.watchTailscale(this.session.signal);
  }

  disconnect(): void {
    this.session?.abort();
    this.session = null;
    this.client = null;
    this.endpoint = null;
    this.connected.set(false);
    this.tailscale.set([]);
  }

  tailscaleEndpoint(tag: string): TailscaleEndpointStatus | undefined {
    return this.tailscale().find((e) => e.endpointTag === tag);
  }

  /** Continuous ping; resolves when the stream ends or `signal` aborts. */
  ping(endpointTag: string, peerIP: string, onResult: (r: TailscalePingResponse) => void, signal: AbortSignal) {
    return this.require().stream<TailscalePingResponse>('StartTailscalePing', { endpointTag, peerIP }, onResult, signal);
  }

  /** Selects an exit node by stable ID; an empty ID clears it. */
  async setExitNode(endpointTag: string, stableID: string): Promise<void> {
    await this.require().unary('SetTailscaleExitNode', { endpointTag, stableID });
  }

  async logout(endpointTag: string): Promise<void> {
    await this.require().unary('TailscaleLogout', { endpointTag });
  }

  /** Live status of one NetBird endpoint (sing-box 1.15+); ends when `signal` aborts. */
  subscribeNetBirdStatus(endpointTag: string, onStatus: (status: NetBirdEndpointStatus) => void, signal: AbortSignal) {
    return this.require().stream<NetBirdEndpointStatus>('SubscribeNetBirdStatus', { endpointTag }, onStatus, signal);
  }

  /** Continuous ping to one NetBird peer by public key; resolves when the stream ends. */
  netBirdPing(endpointTag: string, publicKey: string, onResult: (r: NetBirdPingResponse) => void, signal: AbortSignal) {
    return this.require().stream<NetBirdPingResponse>('StartNetBirdPing', { endpointTag, publicKey }, onResult, signal);
  }

  /** Chooses the exit node: mode "default", "disabled", "network" (networkID) or "peer" (publicKey). */
  async setNetBirdExitNode(endpointTag: string, selection: NetBirdExitNodeSelection): Promise<void> {
    await this.require().unary('SetNetBirdExitNode', { endpointTag, selection });
  }

  /** Enables or disables the listed networks (site-to-site routes) for this endpoint. */
  async setNetBirdNetworks(endpointTag: string, networkIDs: string[], enabled: boolean): Promise<void> {
    await this.require().unary('SetNetBirdNetworks', { endpointTag, networkIDs, enabled });
  }

  /** Starts the interactive NetBird login (the core opens the browser authentication). */
  async netBirdLogin(endpointTag: string): Promise<void> {
    await this.require().unary('NetBirdLogin', { endpointTag });
  }

  async netBirdLogout(endpointTag: string): Promise<void> {
    await this.require().unary('NetBirdLogout', { endpointTag });
  }

  subscribeTaildropInbox(endpointTag: string, onInbox: (inbox: TaildropInbox) => void, signal: AbortSignal) {
    return this.require().stream<TaildropInbox>('SubscribeTaildropInbox', { endpointTag }, onInbox, signal);
  }

  /** Current inbox once: the first message of SubscribeTaildropInbox. */
  async fetchTaildropInbox(endpointTag: string): Promise<TaildropInbox> {
    const abort: AbortController = new AbortController();
    let inbox: TaildropInbox | undefined;
    await this.subscribeTaildropInbox(
      endpointTag,
      (message) => {
        inbox = message;
        abort.abort();
      },
      abort.signal,
    ).catch((e) => {
      if (!inbox) throw e;
    });
    if (!inbox) throw new Error('Taildrop inbox unavailable');
    return inbox;
  }

  async markTaildropInboxRead(endpointTag: string): Promise<void> {
    await this.require().unary('MarkTaildropInboxRead', { endpointTag });
  }

  async deleteTaildropFile(endpointTag: string, name: string): Promise<void> {
    await this.require().unary('DeleteTaildropFile', { endpointTag, name });
  }

  async cancelTaildropReceiving(endpointTag: string, senderID: string, name: string): Promise<void> {
    await this.require().unary('CancelTaildropReceiving', { endpointTag, senderID, name });
  }

  /** Streams a received file into `target` (a native path chosen by the user); see taildrop-download.ts. */
  async downloadTaildropFile(
    endpointTag: string,
    name: string,
    size: number,
    target: string,
    onProgress?: (written: number, total: number) => void,
  ): Promise<void> {
    const tempDir: string = await this.nativeService.path('taildrop-incoming');
    await this.nativeService.ensureDir(tempDir);
    await downloadToFile(this.require(), endpointTag, name, size, tempDir, target, onProgress);
  }

  /** Opens a SendTaildropFiles stream (start, chunks, fileDone…) — used by TaildropSendService. */
  sendTaildropStream(onMessage: (message: TaildropSendServerMessage) => void) {
    return this.require().bidi<object, TaildropSendServerMessage>('SendTaildropFiles', onMessage);
  }

  /** Streams a network quality test (download/upload capacity, like speed.clickhouse & Mensura). */
  networkQualityTest(
    request: NetworkQualityTestRequest,
    onProgress: (progress: NetworkQualityTestProgress) => void,
    signal: AbortSignal,
  ) {
    return this.require().stream<NetworkQualityTestProgress>('StartNetworkQualityTest', request, onProgress, signal);
  }

  /** Streams a STUN test (external address and NAT behavior) through an outbound. */
  stunTest(request: STUNTestRequest, onProgress: (progress: STUNTestProgress) => void, signal: AbortSignal) {
    return this.require().stream<STUNTestProgress>('StartSTUNTest', request, onProgress, signal);
  }

  /** Deprecation warnings for the running configuration (fields sing-box plans to remove). */
  async deprecatedWarnings(): Promise<DeprecatedWarnings> {
    return this.require().unary<DeprecatedWarnings>('GetDeprecatedWarnings');
  }

  subscribeOpenConnectStatus(onUpdate: (update: OpenConnectStatusUpdate) => void, signal: AbortSignal) {
    return this.require().stream<OpenConnectStatusUpdate>('SubscribeOpenConnectStatus', {}, onUpdate, signal);
  }

  subscribeOpenVPNStatus(onUpdate: (update: OpenVPNStatusUpdate) => void, signal: AbortSignal) {
    return this.require().stream<OpenVPNStatusUpdate>('SubscribeOpenVPNStatus', {}, onUpdate, signal);
  }

  async submitOpenConnectAuth(submission: OpenConnectAuthResponseSubmission): Promise<void> {
    await this.require().unary('SubmitOpenConnectAuthResponse', submission);
  }

  async cancelOpenConnectAuth(cancel: OpenConnectAuthChallengeCancel): Promise<void> {
    await this.require().unary('CancelOpenConnectAuthChallenge', cancel);
  }

  async submitOpenVPNChallenge(submission: OpenVPNChallengeSubmission): Promise<void> {
    await this.require().unary('SubmitOpenVPNChallengeResponse', submission);
  }

  async cancelOpenVPNChallenge(cancel: OpenVPNChallengeCancel): Promise<void> {
    await this.require().unary('CancelOpenVPNChallenge', cancel);
  }

  subscribeUSBIPServerStatus(onUpdate: (update: USBIPServerStatusUpdate) => void, signal: AbortSignal) {
    return this.require().stream<USBIPServerStatusUpdate>('SubscribeUSBIPServerStatus', {}, onUpdate, signal);
  }

  /** Opens the ProvideUSBDevices provider stream (attach/detach devices of dynamic USB/IP servers). */
  provideUSBDevices(onMessage: (message: unknown) => void) {
    return this.require().bidi<object, unknown>('ProvideUSBDevices', onMessage);
  }

  /** Opens `sing-box api tailscale ssh` in a terminal window (needs a TUN inbound to route to the peer). */
  async openSsh(endpointTag: string, target: string): Promise<void> {
    const command: string = [await this.cliPrefix(), 'tailscale', 'ssh', '--endpoint', this.platformService.quote(endpointTag), target].join(' ');
    await this.platformService.openTerminal(command, `SSH ${target}`);
  }

  private async cliPrefix(): Promise<string> {
    const endpoint: DaemonEndpoint | null = this.endpoint;
    if (!endpoint) throw new Error('Service is not running');
    const p: PlatformService = this.platformService;
    return [
      p.quote(p.nativePath(await this.coreBinaryService.binary())),
      'api',
      '--url',
      p.quote(endpoint.baseUrl),
      '--secret',
      p.quote(endpoint.secret),
    ].join(' ');
  }

  private require(): DaemonClient {
    if (!this.client) throw new Error('Service is not running');
    return this.client;
  }

  /** Keeps a SubscribeTailscaleStatus stream open for the whole session, resubscribing on drops. */
  private async watchTailscale(signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.client) {
      try {
        await this.client.stream<{ endpoints: TailscaleEndpointStatus[] }>(
          'SubscribeTailscaleStatus',
          {},
          (update) => {
            this.tailscale.set(update.endpoints);
            this.tailscaleStateService.rememberPeerNames(update.endpoints);
          },
          signal,
        );
      } catch (e) {
        if (signal.aborted) return;
        // Profiles without Tailscale endpoints answer UNIMPLEMENTED / UNAVAILABLE: nothing to show.
        if (e instanceof GrpcWebError && e.code === GrpcStatus.UNIMPLEMENTED) {
          this.tailscale.set([]);
          return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, RESUBSCRIBE_DELAY));
    }
  }
}
