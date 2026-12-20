import { Diagnostic } from '@codemirror/lint';
import { PathSegment, ScannedProperty, scanJson } from './json-path';

/**
 * Static lint for fields sing-box 1.14.10 removed and 1.15/1.16 removes or reworks (see the
 * upgrade notes): each rule fires on a property key, optionally only inside a matching container
 * (e.g. the Hysteria v1 tuning fields only apply to `type: hysteria` outbounds). Complements the
 * runtime GetDeprecatedWarnings RPC, which the Log screen shows for the running config.
 */
interface Rule {
  /** Property key to flag. */
  key: string;
  message: string;
  /**
   * Extra condition; `containerType` is the value of the `type` sibling of the property's
   * container (undefined when the config has not typed it yet).
   */
  when?: (path: PathSegment[], containerType: string | undefined) => boolean;
}

const RULES: Rule[] = [
  {
    key: 'independent_cache',
    message: 'Removed in sing-box 1.16: DNS servers no longer cache independently.',
  },
  {
    key: 'store_rdrc',
    message: 'Removed in sing-box 1.16: store_rdrc has been replaced by response caching.',
  },
  {
    key: 'ip_cidr',
    message: 'Removed in sing-box 1.16: match IP rules through rule-sets (match_response) instead.',
    // Only route rules: rule-sets (inline or remote) are the replacement and keep their rules,
    // and an inline rule-set's rules sit under route.rule_set.
    when: (path) => path[0] === 'route' && !path.includes('rule_set'),
  },
  {
    key: 'ip_is_private',
    message: 'Removed in sing-box 1.16: match private-IP rules through rule-sets (match_response) instead.',
    when: (path) => path[0] === 'route' && !path.includes('rule_set'),
  },
  {
    key: 'strategy',
    message: 'Removed in sing-box 1.16: DNS strategy moved to per-query server selection.',
    when: (path) => path[0] === 'dns',
  },
  {
    key: 'rule_set_ip_cidr_accept_empty',
    message: 'Removed in sing-box 1.16: moved into rule-set matching options.',
    when: (path) => path[0] === 'route',
  },
  // Hysteria (v1) tuning fields, gone with the protocol's removal in 1.16.
  ...['recv_window_conn', 'recv_window', 'recv_window_client', 'max_conn_client', 'disable_mtu_discovery'].map(
    (key): Rule => ({
      key,
      message: `Removed in sing-box 1.16 with Hysteria (v1); migrate to Hysteria2.`,
      when: (_path, containerType) => containerType === 'hysteria',
    }),
  ),
  {
    key: 'download_detour',
    message: 'Removed in sing-box 1.16: remote rule-sets download through http_client now.',
    when: (path) => path.includes('rule_set'),
  },
  {
    key: 'acme',
    message: 'Removed in sing-box 1.16: declare ACME under the top-level certificate instead of inline TLS.',
    when: (path) => path.includes('tls'),
  },
  // Services sing-box 1.14.10 removed; flagged on the `type` key of their services[] entries.
  ...['ccm', 'ocm'].map(
    (service): Rule => ({
      key: 'type',
      message: `Removed in sing-box 1.14.10: the ${service} service is gone; use ADE instead.`,
      when: (path, containerType) => containerType === service && path[0] === 'services',
    }),
  ),
];

/** Deprecation warnings for a (possibly incomplete, commented) configuration. */
export function deprecationDiagnostics(text: string): Diagnostic[] {
  if (!text.trim()) return [];
  let scan;
  try {
    scan = scanJson(text);
  } catch {
    return [];
  }
  const typeCache = new Map<string, string | undefined>();
  const diagnostics: Diagnostic[] = [];
  for (const prop of scan.properties) {
    for (const rule of RULES) {
      if (prop.key !== rule.key) continue;
      if (rule.when) {
        const containerPath: PathSegment[] = prop.path.slice(0, -1);
        const cacheKey: string = containerPath.join('\u0000');
        let containerType: string | undefined = typeCache.get(cacheKey);
        if (!typeCache.has(cacheKey)) {
          containerType = lookupType(scan, [...containerPath, 'type']);
          typeCache.set(cacheKey, containerType);
        }
        if (!rule.when(prop.path, containerType)) continue;
      }
      diagnostics.push({
        from: prop.from,
        to: prop.to,
        severity: 'warning',
        message: rule.message,
      });
    }
  }
  return diagnostics;
}

function lookupType(scan: { properties: ScannedProperty[] }, path: PathSegment[]): string | undefined {
  const key: string = path.join('\u0000');
  for (const p of scan.properties) {
    if (p.path.join('\u0000') === key) return p.valueText;
  }
  return undefined;
}