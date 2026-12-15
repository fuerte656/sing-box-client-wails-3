import { CompletionContext, CompletionResult, completionStatus } from '@codemirror/autocomplete';
import type { SchemaService } from '../core/schema.service';
import { PathSegment, currentFrame, scanJson } from './json-path';

/**
 * A JSON Schema node (or node map). The schema keywords are declared so dot access stays
 * legal under noPropertyAccessFromIndexSignature; anything else falls through the index.
 */
interface Json {
  type?: any;
  const?: any;
  enum?: any;
  items?: any;
  properties?: any;
  oneOf?: any;
  anyOf?: any;
  $ref?: any;
  [key: string]: any;
}

/**
 * CodeMirror completion source driven by the installed sing-box's JSON Schema. Suggests
 * property names for the object the cursor sits in (narrowed by the enclosing item's
 * `type` discriminator, e.g. the outbound type) and enum/const values where the schema
 * fixes them. Inert while the schema is unavailable.
 */
export function schemaCompletion(schemaService: SchemaService) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (completionStatus(context.state) !== 'pending') return null;
    const schema: Json | null = await schemaService.schema();
    if (!schema) return null;

    const doc: string = context.state.doc.toString();
    const pos: number = context.pos;
    const scan = scanJson(doc, pos);
    const frame = currentFrame(scan);

    // Path of the value being completed, and whether a property name or a value is expected.
    let path: PathSegment[];
    let wantKey: boolean;
    if (!frame) {
      path = [];
      wantKey = true;
    } else if (frame.kind === 'array') {
      path = [...frame.path, frame.index];
      wantKey = false;
    } else if (frame.valueMode && frame.pendingKey != null) {
      path = [...frame.path, frame.pendingKey];
      wantKey = false;
    } else {
      path = frame.path;
      wantKey = true;
    }

    // The `type` value of the container being completed, when present (branch narrowing).
    const typeSibling: string | undefined =
      frame && frame.kind === 'object' && !frame.valueMode
        ? lookupScalar(scan, [...frame.path, 'type'])
        : frame && frame.kind === 'object' && frame.pendingKey != null
          ? lookupScalar(scan, [...frame.path, 'type'])
          : undefined;

    const options: CompletionOption[] = wantKey
      ? propertyOptions(schema, path, typeSibling)
      : valueOptions(schema, path, typeSibling);
    if (!options.length) return null;

    // Replace the partial key being typed (inside its quotes); never the quotes themselves.
    let from = pos;
    const before: string = doc.slice(Math.max(0, pos - 200), pos);
    const open: number = before.lastIndexOf('"');
    if (open >= 0 && !before.slice(open).includes('\\')) from = pos - (before.length - open - 1);
    return { from, to: pos, options, validFor: /^[^"]*$/ };
  };
}

interface CompletionOption {
  label: string;
  detail?: string;
  type?: string;
  apply?: string;
  boost?: number;
}

/** Property names allowed at `path`, merged across schema branches (narrowed by `type`). */
function propertyOptions(schema: Json, path: PathSegment[], type: string | undefined): CompletionOption[] {
  const node: Json | null = resolve(schema, path, type);
  if (!node) return [];
  const props: Json = collectProperties(node);
  return Object.entries(props)
    .map(([name, schemas]) => ({
      label: name,
      detail: summarize(schemas),
      type: 'property',
      // Common keys first while typing; alphabetical within a group.
      boost: name.length <= 6 ? 1 : 0,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Values the schema fixes at `path`: const / enum alternatives, booleans. */
function valueOptions(schema: Json, path: PathSegment[], type: string | undefined): CompletionOption[] {
  const node: Json | null = resolve(schema, path, type);
  if (!node) return [];
  const options: CompletionOption[] = [];
  for (const alt of flatten(node)) {
    if (typeof alt.const === 'string' || typeof alt.const === 'number' || typeof alt.const === 'boolean') {
      options.push({ label: String(alt.const), type: 'class', detail: 'fixed value' });
    }
    if (Array.isArray(alt.enum)) {
      for (const v of alt.enum) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          options.push({ label: String(v), type: 'class' });
        }
      }
    }
    if (alt.type === 'boolean') {
      options.push({ label: 'true', type: 'class' }, { label: 'false', type: 'class' });
    }
  }
  return dedupe(options);
}

/**
 * Walks the schema along `path`, following $refs and merging oneOf/anyOf branches; branches
 * whose `type` discriminator const does not match `type` are dropped.
 */
function resolve(schema: Json, path: PathSegment[], type: string | undefined): Json | null {
  let nodes: Json[] = [schema];
  for (const segment of path) {
    const next: Json[] = [];
    for (const node of nodes) {
      for (const branch of flatten(node)) {
        if (typeof segment === 'number') {
          if (branch.items) next.push(branch.items);
        } else if (branch.properties && branch.properties[segment]) {
          next.push(branch.properties[segment]);
        }
      }
    }
    // Narrow again at each level so a nested discriminator applies (route.rules[].action...).
    nodes = type ? narrow(next, type) : next;
    if (!nodes.length) return null;
  }
  return nodes.length === 1 ? nodes[0] : { anyOf: nodes };
}

/** Drops branches with a non-matching `type` const; keeps branches without a discriminator. */
function narrow(nodes: Json[], type: string): Json[] {
  const matched = nodes.filter((n) => {
    const t = n.properties?.type;
    return t == null || t.const == null || t.const === type || (Array.isArray(t.enum) && t.enum.includes(type));
  });
  return matched.length ? matched : nodes;
}

/** Merges the property maps of all branches (with their schemas collected in arrays). */
function collectProperties(node: Json): Record<string, Json[]> {
  const props: Record<string, Json[]> = {};
  for (const branch of flatten(node)) {
    for (const [name, sub] of Object.entries(branch.properties ?? {})) {
      (props[name] ??= []).push(sub as Json);
    }
  }
  return props;
}

/** Expands $refs and oneOf/anyOf into a flat list of object schemas. */
function flatten(node: Json, root?: Json, depth = 0): Json[] {
  if (depth > 8 || node == null || typeof node !== 'object') return [];
  const base: Json = root ?? (node.$ref ? node : node);
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
    const target: Json | null = lookupRef(base, node.$ref);
    return target ? flatten(target, base, depth + 1) : [];
  }
  const combined: Json[] = [...(node.oneOf ?? []), ...(node.anyOf ?? [])];
  if (!combined.length) return [node];
  const out: Json[] = [];
  for (const c of combined) out.push(...flatten(c, base, depth + 1));
  return out;
}

function lookupRef(root: Json, ref: string): Json | null {
  let node: any = root;
  for (const part of ref.slice(2).split('/')) {
    node = node?.[part];
    if (node == null) return null;
  }
  return node as Json;
}

function lookupScalar(scan: { properties: { path: PathSegment[]; valueText?: string }[] }, path: PathSegment[]): string | undefined {
  const key: string = path.join('\u0000');
  for (const p of scan.properties) {
    if (p.path.join('\u0000') === key) return p.valueText;
  }
  return undefined;
}

/** Short human-readable type of a property for the completion detail column. */
function summarize(schemas: Json[]): string {
  const kinds = new Set<string>();
  const enums = new Set<string>();
  for (const s of flattenAll(schemas)) {
    if (typeof s.type === 'string') kinds.add(s.type);
    else if (s.$ref) kinds.add(refName(s.$ref));
    if (Array.isArray(s.enum)) for (const v of s.enum) enums.add(String(v));
  }
  if (enums.size) return `one of: ${[...enums].slice(0, 6).join(', ')}${enums.size > 6 ? '…' : ''}`;
  return [...kinds].slice(0, 3).join(' | ');
}

function flattenAll(schemas: Json[]): Json[] {
  const out: Json[] = [];
  for (const s of schemas) out.push(...flatten(s));
  return out;
}

function refName(ref: string): string {
  return ref.split('/').pop() ?? ref;
}

function dedupe(options: CompletionOption[]): CompletionOption[] {
  const seen = new Set<string>();
  return options.filter((o) => (seen.has(o.label) ? false : (seen.add(o.label), true)));
}