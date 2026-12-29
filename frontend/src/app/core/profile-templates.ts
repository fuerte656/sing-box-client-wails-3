/**
 * Configuration templates for new local profiles (feature #7/#9): a bare starter, a Hysteria2
 * outbound with the optional NAT-traversal realm wizard, a Snell v6 outbound, and — on cores
 * that support them (sing-box 1.15+) — NetBird endpoints and Tailcat outbounds. Every builder
 * produces a complete sing-box config with log/inbounds/outbounds so the result is immediately
 * checkable.
 */

export type TemplateKind = 'blank' | 'hysteria2' | 'snell' | 'netbird' | 'tailcat';

export interface TemplateOption {
  kind: TemplateKind;
  name: string;
  description: string;
}

export const PROFILE_TEMPLATES: TemplateOption[] = [
  { kind: 'blank', name: 'Blank', description: 'Empty configuration with a direct outbound' },
  { kind: 'hysteria2', name: 'Hysteria2', description: 'Hysteria2 outbound with optional BBR tuning, obfs and realm (NAT traversal)' },
  { kind: 'snell', name: 'Snell', description: 'Snell v6 outbound' },
  // Offered only when the installed core's schema declares the type (sing-box 1.15+).
  { kind: 'netbird', name: 'NetBird', description: 'NetBird mesh endpoint (sing-box 1.15+): register with a setup key' },
  { kind: 'tailcat', name: 'Tailcat', description: 'Tailcat peer-to-peer outbound (sing-box 1.15+): Tailscale data plane without the control plane' },
];

export interface Hysteria2TemplateOptions {
  server: string;
  serverPort: number;
  password: string;
  /** Brutal bandwidth in Mbps; empty disables the congestion controller (BBR profile included). */
  upMbps?: string;
  downMbps?: string;
  bbrProfile?: 'standard' | 'conservative' | 'aggressive';
  obfs?: 'none' | 'salamander' | 'gecko';
  obfsPassword?: string;
  tlsServerName?: string;
  utlsFingerprint?: string;
  /** NAT traversal (realm): all fields optional; a realm is built from serverUrl + realmId. */
  realmServerUrl?: string;
  realmToken?: string;
  realmId?: string;
  stunServers?: string[];
  realmIpVersion?: 'dual' | 'ipv4' | 'ipv6';
  portMapping?: boolean;
}

export interface SnellTemplateOptions {
  server: string;
  serverPort: number;
  psk?: string;
}

export interface NetBirdTemplateOptions {
  /** The setup key from the NetBird dashboard; registers the peer. */
  setupKey: string;
  /** Defaults to https://api.netbird.io:443 when empty. */
  managementUrl?: string;
  hostname?: string;
  /** Network ID, name, IP or public key of the exit node to use. */
  exitNode?: string;
}

export interface TailcatTemplateOptions {
  /** This peer's key (`sing-box generate tailcat-keypair` or the wizard's generator). */
  privateKey: string;
  /** The peer this connects to; its public key. */
  serverPublicKey: string;
  preSharedKey?: string;
  serverDiscoKey?: string;
}

interface ConfigObject {
  log?: Record<string, unknown>;
  inbounds?: Record<string, unknown>[];
  outbounds?: Record<string, unknown>[];
  [key: string]: unknown;
}

/** The wizard fields of every template, as one bag (only the chosen kind's entry is read). */
export interface TemplateBuildOptions {
  hysteria2?: Hysteria2TemplateOptions;
  snell?: SnellTemplateOptions;
  netbird?: NetBirdTemplateOptions;
  tailcat?: TailcatTemplateOptions;
}

/** Builds a template's configuration content; throws on missing required template fields. */
export function buildTemplate(kind: TemplateKind, options: TemplateBuildOptions = {}): string {
  const config: ConfigObject = {
    log: { level: 'info' },
    inbounds: [],
    outbounds: [],
  };
  if (kind === 'blank') {
    config.outbounds!.push({ type: 'direct', tag: 'direct' });
  } else if (kind === 'hysteria2') {
    config.outbounds!.push(hysteria2Outbound(options.hysteria2!));
  } else if (kind === 'snell') {
    config.outbounds!.push(snellOutbound(options.snell!));
  } else if (kind === 'netbird') {
    // NetBird lives in endpoints; the mesh's DNS would join it once traffic routing is set up.
    const built: ConfigObject = { log: { level: 'info' } };
    built['endpoints'] = [netbirdEndpoint(options.netbird!)];
    return `${JSON.stringify(built, null, 2)}\n`;
  } else {
    config.outbounds!.push(tailcatOutbound(options.tailcat!));
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

function hysteria2Outbound(o: Hysteria2TemplateOptions): Record<string, unknown> {
  if (!o.server.trim()) throw new Error('Enter the Hysteria2 server address');
  if (!o.password.trim()) throw new Error('Enter the Hysteria2 password');
  const outbound: Record<string, unknown> = {
    type: 'hysteria2',
    tag: 'hysteria2',
    server: o.server.trim(),
    server_port: clampPort(o.serverPort),
    password: o.password,
  };
  const up: number = Number(o.upMbps);
  const down: number = Number(o.downMbps);
  if (up > 0 && down > 0) {
    outbound['up_mbps'] = up;
    outbound['down_mbps'] = down;
    outbound['bbr_profile'] = o.bbrProfile ?? 'standard';
  }
  if (o.obfs && o.obfs !== 'none') {
    outbound['obfs'] = { type: o.obfs, password: o.obfsPassword ?? '' };
  }
  const tls: Record<string, unknown> = { enabled: true };
  if (o.tlsServerName?.trim()) tls['server_name'] = o.tlsServerName.trim();
  if (o.utlsFingerprint) tls['utls'] = { enabled: true, fingerprint: o.utlsFingerprint };
  outbound['tls'] = tls;
  const realm = realmOptions(o);
  if (realm) outbound['realm'] = realm;
  return outbound;
}

/** The realm block, or null when NAT traversal is not configured. */
function realmOptions(o: Hysteria2TemplateOptions): Record<string, unknown> | null {
  const serverUrl: string = (o.realmServerUrl ?? '').trim();
  const realmId: string = (o.realmId ?? '').trim();
  if (!serverUrl && !realmId) return null;
  if (!serverUrl) throw new Error('Enter the realm server URL for NAT traversal');
  if (!realmId) throw new Error('Enter the realm ID for NAT traversal');
  const realm: Record<string, unknown> = {
    server_url: serverUrl,
    realm_id: realmId,
  };
  if (o.realmToken?.trim()) realm['token'] = o.realmToken.trim();
  const stun: string[] = (o.stunServers ?? []).map((s) => s.trim()).filter(Boolean);
  if (stun.length) realm['stun_servers'] = stun;
  realm['ip_version'] = o.realmIpVersion === 'ipv4' ? 4 : o.realmIpVersion === 'ipv6' ? 6 : 0;
  if (o.portMapping) realm['port_mapping'] = { enabled: true };
  return realm;
}

function snellOutbound(o: SnellTemplateOptions): Record<string, unknown> {
  if (!o.server.trim()) throw new Error('Enter the Snell server address');
  return {
    type: 'snell',
    version: 6,
    tag: 'snell',
    server: o.server.trim(),
    server_port: clampPort(o.serverPort),
    ...(o.psk?.trim() ? { psk: o.psk.trim() } : {}),
  };
}

function netbirdEndpoint(o: NetBirdTemplateOptions): Record<string, unknown> {
  if (!o.setupKey.trim()) throw new Error('Enter the NetBird setup key');
  const endpoint: Record<string, unknown> = { type: 'netbird', tag: 'netbird', setup_key: o.setupKey.trim() };
  if (o.managementUrl?.trim()) endpoint['management_url'] = o.managementUrl.trim();
  if (o.hostname?.trim()) endpoint['hostname'] = o.hostname.trim();
  if (o.exitNode?.trim()) endpoint['exit_node'] = o.exitNode.trim();
  return endpoint;
}

function tailcatOutbound(o: TailcatTemplateOptions): Record<string, unknown> {
  if (!o.privateKey.trim()) throw new Error('Enter or generate the Tailcat private key');
  if (!o.serverPublicKey.trim()) throw new Error("Enter the peer's Tailcat public key");
  const outbound: Record<string, unknown> = {
    type: 'tailcat',
    tag: 'tailcat',
    private_key: o.privateKey.trim(),
    server_public_key: o.serverPublicKey.trim(),
  };
  if (o.preSharedKey?.trim()) outbound['pre_shared_key'] = o.preSharedKey.trim();
  if (o.serverDiscoKey?.trim()) outbound['server_disco_key'] = o.serverDiscoKey.trim();
  return outbound;
}

function clampPort(port: number): number {
  return Math.max(1, Math.min(Math.round(port) || 443, 65535));
}

/** Browser fingerprints offered by the TLS spoof helper (OutboundUTLSOptions.fingerprint). */
export const UTLS_FINGERPRINTS: string[] = [
  'chrome',
  'chrome_psk',
  'chrome_psk_shuffle',
  'chrome_padding_psk_shuffle',
  'chrome_pq',
  'chrome_pq_psk',
  'firefox',
  'edge',
  'safari',
  'ios',
  'android',
  '360',
  'qq',
  'random',
  'randomized',
];