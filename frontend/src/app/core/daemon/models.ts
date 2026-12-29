/** Shapes of daemon.StartedService messages (see daemon.proto.json), as decoded by protobufjs. */

export interface TailscalePeer {
  hostName: string;
  dnsName: string;
  os: string;
  tailscaleIPs: string[];
  online: boolean;
  /** This peer is the current exit node. */
  exitNode: boolean;
  /** This peer offers itself as an exit node. */
  exitNodeOption: boolean;
  active: boolean;
  rxBytes: number;
  txBytes: number;
  /** Unix seconds; 0 when key expiry is disabled. */
  keyExpiry: number;
  stableID: string;
  expired: boolean;
  sshHostKeys: string[];
  /** Shared into this tailnet from another one. */
  shareeNode: boolean;
  /** Unix seconds. */
  lastSeen: number;
  canReceiveFiles: boolean;
}

export interface TailscaleUserGroup {
  userID: number;
  loginName: string;
  displayName: string;
  profilePicURL: string;
  peers: TailscalePeer[];
}

export interface TailscaleEndpointStatus {
  endpointTag: string;
  /** Tailscale ipn backend state: NoState, NeedsLogin, NeedsMachineAuth, Stopped, Starting, Running. */
  backendState: string;
  stateText: string;
  authURL: string;
  networkName: string;
  magicDNSSuffix: string;
  self: TailscalePeer | null;
  userGroups: TailscaleUserGroup[];
  exitNode: TailscalePeer | null;
  keyAuth: boolean;
  canShareFiles: boolean;
  waitingFileCount: number;
  receivingFileCount: number;
  unreadFileCount: number;
  certDomains: string[];
}

export interface TailscalePingResponse {
  latencyMs: number;
  isDirect: boolean;
  endpoint: string;
  derpRegionID: number;
  derpRegionCode: string;
  error: string;
  peerRelay: string;
}

export interface TaildropFile {
  name: string;
  size: number;
  senderName: string;
  /** Unix seconds. */
  modifiedAt: number;
}

export interface TaildropReceivingFile {
  name: string;
  size: number;
  receivedBytes: number;
  senderID: string;
  senderName: string;
}

export interface TaildropInbox {
  endpointTag: string;
  files: TaildropFile[];
  receiving: TaildropReceivingFile[];
}

export interface DownloadTaildropFileChunk {
  size: number;
  data: Uint8Array;
}

/** Progress of one file of SendTaildropFiles. */
export interface TaildropSendProgress {
  fileIndex: number;
  sentBytes: number;
  fileCompleted: boolean;
}

/** Server messages of SendTaildropFiles (a oneof: either field is set). */
export interface TaildropSendServerMessage {
  progress?: TaildropSendProgress;
  /** Bytes sing-box has read from the stream so far (acknowledged about every 1 MiB). */
  receivedBytes?: number;
}

/** Request of StartNetworkQualityTest (the Apple Mensura-style capacity test). */
export interface NetworkQualityTestRequest {
  /** Empty uses the core default (https://mensura.cdn-apple.com/api/v1/gm/config). */
  configURL?: string;
  /** Empty tests the first outbound. */
  outboundTag?: string;
  serial?: boolean;
  http3?: boolean;
  maxRuntimeSeconds?: number;
}

/** Progress of StartNetworkQualityTest; phase 3 (isFinal) carries the result. */
export interface NetworkQualityTestProgress {
  /** 0 idle, 1 download, 2 upload, 3 done. */
  phase: number;
  downloadCapacity?: number;
  uploadCapacity?: number;
  downloadRPM?: number;
  uploadRPM?: number;
  idleLatencyMs?: number;
  elapsedMs?: number;
  isFinal?: boolean;
  error?: string;
  downloadCapacityAccuracy?: number;
  uploadCapacityAccuracy?: number;
  downloadRPMAccuracy?: number;
  uploadRPMAccuracy?: number;
}

/** Request of StartSTUNTest. */
export interface STUNTestRequest {
  /** Empty uses the core default (stun.voipgate.com:3478); port 3478 is implied. */
  server?: string;
  /** Empty tests through the first outbound. */
  outboundTag?: string;
}

/** Progress of StartSTUNTest; phase 3 (isFinal) carries the result. */
export interface STUNTestProgress {
  /** 0 binding, 1 NAT mapping, 2 NAT filtering, 3 done. */
  phase: number;
  externalAddr?: string;
  latencyMs?: number;
  /** 0 unknown, 2 endpoint independent, 3 address dependent, 4 address and port dependent. */
  natMapping?: number;
  natFiltering?: number;
  isFinal?: boolean;
  error?: string;
  natTypeSupported?: boolean;
}

/** A deprecation found in the running configuration (GetDeprecatedWarnings). */
export interface DeprecatedWarning {
  message: string;
  /** True when the field still works in the current version but is going away. */
  impending: boolean;
  migrationLink?: string;
  description?: string;
  deprecatedVersion?: string;
  scheduledVersion?: string;
}

export interface DeprecatedWarnings {
  warnings?: DeprecatedWarning[];
}

export interface USBSharedDevice {
  busId?: string;
  stableId?: string;
  /** USB_BACKEND_* as a name, e.g. "USB_BACKEND_DYNAMIC". */
  backend?: string;
  /** USB_DEVICE_STATE_* as a name, e.g. "USB_DEVICE_STATE_ATTACHED". */
  state?: string;
}

export interface USBIPServerStatus {
  serverTag: string;
  devices?: USBSharedDevice[];
}

export interface USBIPServerStatusUpdate {
  servers?: USBIPServerStatus[];
}

export interface OpenConnectTunnelInfo {
  server?: string;
  flavor?: string;
  transport?: string;
  ipv4?: string[];
  ipv6?: string[];
  dns?: string[];
  mtu?: number;
  /** Unix seconds. */
  connectedSince?: number;
}

/** One field of an OpenConnect auth form (kind: text, password, ...). */
export interface OpenConnectAuthFormField {
  submissionKey: string;
  name?: string;
  label?: string;
  kind?: string;
  value?: string;
  options?: { value: string; label: string }[];
}

export interface OpenConnectAuthChallenge {
  id: string;
  banner?: string;
  message?: string;
  error?: string;
  form?: { fields?: OpenConnectAuthFormField[] };
  /** Set when authentication continues in a web browser. */
  browser?: { url: string; finalURL?: string; cookieNames?: string[] };
}

export interface OpenConnectEndpointStatus {
  endpointTag: string;
  state: string;
  stateText?: string;
  authChallenge?: OpenConnectAuthChallenge;
  error?: string;
  tunnelInfo?: OpenConnectTunnelInfo;
}

export interface OpenConnectStatusUpdate {
  endpoints?: OpenConnectEndpointStatus[];
}

/** A field submission of an OpenConnect form challenge. */
export interface OpenConnectAuthFormResponse {
  /** submissionKey → value. */
  values?: Record<string, string>;
}

export interface OpenConnectAuthResponseSubmission {
  endpointTag: string;
  challengeID: string;
  form?: OpenConnectAuthFormResponse;
}

export interface OpenConnectAuthChallengeCancel {
  endpointTag: string;
  challengeID: string;
}

export interface OpenVPNTunnelInfo {
  server?: string;
  network?: string;
  ipv4?: string[];
  ipv6?: string[];
  dns?: string[];
  mtu?: number;
  /** Unix seconds. */
  connectedSince?: number;
  cipher?: string;
}

/** An authentication challenge of an OpenVPN endpoint (password, TOTP, ...). */
export interface OpenVPNChallenge {
  id: string;
  kind?: string;
  username?: string;
  message?: string;
  url?: string;
  secretMessage?: string;
  /** False hides the password input. */
  echo?: boolean;
  previousError?: string;
  /** Unix seconds; the challenge expires after it. */
  deadline?: number;
}

export interface OpenVPNEndpointStatus {
  endpointTag: string;
  state: string;
  stateText?: string;
  challenge?: OpenVPNChallenge;
  error?: string;
  tunnelInfo?: OpenVPNTunnelInfo;
}

export interface OpenVPNStatusUpdate {
  endpoints?: OpenVPNEndpointStatus[];
}

export interface OpenVPNChallengeSubmission {
  endpointTag: string;
  challengeID: string;
  username?: string;
  password?: string;
  secret?: string;
}

export interface OpenVPNChallengeCancel {
  endpointTag: string;
  challengeID: string;
}

/** Generic endpoint state shared by the VPN-style endpoints (NetBirdEndpointStatus.status). */
export interface VPNEndpointStatus {
  endpointTag?: string;
  endpointType?: string;
  protocolName?: string;
  state?: string;
  stateText?: string;
  error?: string;
  lastError?: string;
}

export interface NetBirdPeer {
  publicKey: string;
  hostName: string;
  fqdn: string;
  agentVersion: string;
  netBirdIPs: string[];
  connection: string;
  relayed: boolean;
  endpoint: string;
  relayServer: string;
  expired: boolean;
  exitNode: boolean;
  exitNodeOption: boolean;
  rxBytes: number;
  txBytes: number;
}

/** Exit node choice: "default" | "disabled" | "network" (networkID) | "peer" (publicKey). */
export interface NetBirdExitNodeSelection {
  mode: string;
  networkID?: string;
  publicKey?: string;
}

export interface NetBirdActiveExitNode {
  networkID?: string;
  publicKey?: string;
}

export interface NetBirdExitNodeStatus {
  selection?: NetBirdExitNodeSelection;
  defaultExitNode?: string;
  ipv4?: NetBirdActiveExitNode;
  ipv6?: NetBirdActiveExitNode;
  error?: string;
}

export interface NetBirdNetworkRoute {
  prefix: string;
  domains: string[];
  addresses: string[];
  peers: string[];
  activePeer?: string;
}

export interface NetBirdNetwork {
  id: string;
  enabled: boolean;
  routes: NetBirdNetworkRoute[];
}

export interface NetBirdEndpointStatus {
  status?: VPNEndpointStatus;
  self?: NetBirdPeer;
  peers: NetBirdPeer[];
  exitNode?: NetBirdExitNodeStatus;
  /** Networks flagged as exit-node candidates by the management server. */
  exitNodes: NetBirdNetwork[];
  networks: NetBirdNetwork[];
  registered: boolean;
}

export interface NetBirdPingResponse {
  latencyMs: number;
  isDirect: boolean;
  endpoint?: string;
  relayServer?: string;
  error?: string;
}
