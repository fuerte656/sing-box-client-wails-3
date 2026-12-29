import { describe, expect, it } from 'vitest';
import { protocolTypes, skeletonConfig } from './protocol-skeleton';

/** A miniature of what `sing-box schema` produces: $ref'd shared definitions with oneOf/anyOf
 * candidates carrying const types (the real 1.15 schema points items at $defs.Inbound & co). */
const SCHEMA = {
  $defs: {
    TLSSettings: { type: 'object', properties: { enabled: { type: 'boolean' } } },
    VlessOutbound: {
      type: 'object',
      properties: {
        type: { const: 'vless' },
        server: { type: 'string' },
        server_port: { type: 'integer', minimum: 1, maximum: 65535 },
        tls: { $ref: '#/$defs/TLSSettings' },
      },
      required: ['type', 'server', 'server_port'],
    },
    Inbound: {
      oneOf: [
        {
          type: 'object',
          properties: { type: { const: 'tun' }, mtu: { type: 'integer', default: 9000 } },
          required: ['type', 'mtu'],
        },
        { type: 'object', properties: { type: { const: 'mixed' } }, required: ['type'] },
        // Snell-style: version variants wrapped in their own oneOf, same type const.
        {
          oneOf: [
            { type: 'object', properties: { type: { const: 'snell' }, version: { const: 5 } }, required: ['type', 'version'] },
            { type: 'object', properties: { type: { const: 'snell' }, version: { const: 6 } }, required: ['type', 'version'] },
          ],
        },
      ],
    },
  },
  properties: {
    inbounds: { type: 'array', items: { $ref: '#/$defs/Inbound' } },
    outbounds: { type: 'array', items: { anyOf: [{ $ref: '#/$defs/VlessOutbound' }] } },
    endpoints: {
      type: 'array',
      items: {
        anyOf: [{ type: 'object', properties: { type: { const: 'netbird' } }, required: ['type', 'setup_key'] }],
      },
    },
  },
} as never;

describe('protocolTypes', () => {
  it('lists every declared type per category, following $refs and nested wrappers, deduplicated', () => {
    expect(protocolTypes(SCHEMA)).toEqual([
      { category: 'inbounds', type: 'tun', required: ['mtu'] },
      { category: 'inbounds', type: 'mixed', required: [] },
      { category: 'inbounds', type: 'snell', required: ['version'] },
      { category: 'outbounds', type: 'vless', required: ['server', 'server_port'] },
      { category: 'endpoints', type: 'netbird', required: ['setup_key'] },
    ]);
  });

  it('is empty without a schema', () => {
    expect(protocolTypes(null)).toEqual([]);
  });
});

describe('skeletonConfig', () => {
  it('fills required fields with placeholders and a derived tag', () => {
    const config = JSON.parse(skeletonConfig(SCHEMA, 'outbounds', 'vless')) as Record<string, any>;
    expect(config['log']).toEqual({ level: 'info' });
    expect(config['outbounds']).toHaveLength(1);
    expect(config['outbounds'][0]).toEqual({ type: 'vless', tag: 'vless', server: '', server_port: 0 });
  });

  it('gives an inbound a direct outbound to route through', () => {
    const config = JSON.parse(skeletonConfig(SCHEMA, 'inbounds', 'tun')) as Record<string, any>;
    expect(config['inbounds'][0]).toEqual({ type: 'tun', tag: 'tun', mtu: 9000 });
    expect(config['outbounds']).toEqual([{ type: 'direct', tag: 'direct' }]);
  });

  it('uses the schema default when one exists', () => {
    const config = JSON.parse(skeletonConfig(SCHEMA, 'inbounds', 'tun')) as Record<string, any>;
    expect(config['inbounds'][0].mtu).toBe(9000);
  });

  it('puts an endpoint under endpoints', () => {
    const config = JSON.parse(skeletonConfig(SCHEMA, 'endpoints', 'netbird')) as Record<string, any>;
    expect(config['endpoints'][0]).toEqual({ type: 'netbird', tag: 'netbird', setup_key: '' });
    expect(config['inbounds']).toBeUndefined();
  });

  it('throws for a type the schema does not declare', () => {
    expect(() => skeletonConfig(SCHEMA, 'outbounds', 'nope')).toThrow(/does not know/);
  });

  it('ends with a newline, like the other templates', () => {
    expect(skeletonConfig(SCHEMA, 'outbounds', 'vless').endsWith('}\n')).toBe(true);
  });
});