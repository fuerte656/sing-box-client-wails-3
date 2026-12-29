#!/usr/bin/env node
/**
 * Regenerates core/daemon/daemon.proto.json (the protobufjs descriptor bundle DaemonClient
 * loads) from the sing-box daemon proto kept next to it. Run after a sing-box release that
 * changes daemon/started_service.proto:
 *
 *   npm run proto -- [path/to/started_service.proto]
 *
 * The bundle must keep the exact JSON shape protobufjs' Root.fromJSON expects; the "source"
 * key records where the proto came from.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// The package's ESM entry is the light build (no parse/loadSync); require the full one.
const protobufjs = createRequire(import.meta.url)('protobufjs');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const protoPath = resolve(root, process.argv[2] ?? 'src/app/core/daemon/started_service.proto');
const outPath = resolve(root, process.argv[3] ?? 'src/app/core/daemon/daemon.proto.json');

const source = readFileSync(protoPath, 'utf8');
const parsed = protobufjs.parse(source, { keepCase: true });
const json = parsed.root.toJSON({ keepCase: true });

// parse() does not pull in well-known types on its own; merge the ones the proto imports
// (google/protobuf/empty.proto) from protobufjs' embedded common descriptors.
function mergeNested(target, extra) {
  for (const [key, value] of Object.entries(extra)) {
    const existing = target[key];
    if (
      existing &&
      typeof existing === 'object' &&
      value &&
      typeof value === 'object' &&
      'nested' in value
    ) {
      mergeNested(existing, value.nested);
    } else if (existing === undefined) {
      target[key] = value;
    }
  }
}
for (const wkt of ['google/protobuf/empty.proto']) {
  const descriptor = protobufjs.common[wkt];
  const nested = descriptor && descriptor.nested;
  if (nested) {
    json.nested = json.nested ?? {};
    mergeNested(json.nested, nested);
  }
}

const bundle = {
  source: `${protoPath.split('/src/app/')[1] ?? protoPath} (regenerated with npm run proto)`,
  nested: json.nested,
};
writeFileSync(outPath, `${JSON.stringify(bundle, null, 1)}\n`);

// Sanity: the bundle must load and expose the service the client talks to.
const loaded = protobufjs.Root.fromJSON(JSON.parse(readFileSync(outPath, 'utf8')));
const service = loaded.lookupService('daemon.StartedService');
if (!service) throw new Error('daemon.StartedService missing from the regenerated bundle');
console.log(`wrote ${outPath} with ${Object.keys(service.methods).length} RPCs`);