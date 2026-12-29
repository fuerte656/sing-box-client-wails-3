/**
 * Builds a starting configuration for any protocol the installed sing-box supports, straight
 * from its JSON Schema (`sing-box schema`, 1.14+): every inbound, outbound and endpoint type
 * the schema declares can become a skeleton entry with its required fields filled with
 * placeholders, ready to complete in the editor and validate with `sing-box check`. This is
 * what makes new core releases (e.g. 1.15's netbird, tailcat, ikev2, sstp, masque) usable in
 * the client without a hand-written wizard per protocol.
 */

export type SkeletonCategory = 'inbounds' | 'outbounds' | 'endpoints';

export const SKELETON_CATEGORIES: SkeletonCategory[] = ['inbounds', 'outbounds', 'endpoints'];

export interface ProtocolType {
  category: SkeletonCategory;
  /** The config `type` value, e.g. "vless". */
  type: string;
  /** Property names the schema marks required, besides "type". */
  required: string[];
}

interface SchemaObject {
  properties?: Record<string, SchemaProperty>;
  required?: string[];
  $ref?: string;
}

interface SchemaProperty {
  type?: string;
  const?: string;
  enum?: unknown[];
  default?: unknown;
  $ref?: string;
  [key: string]: unknown;
}

/** Every inbound/outbound/endpoint type the schema declares, in schema order (first wins on duplicates). */
export function protocolTypes(schema: Record<string, unknown> | null): ProtocolType[] {
  if (!schema) return [];
  const types: ProtocolType[] = [];
  const seen: Set<string> = new Set<string>();
  for (const category of SKELETON_CATEGORIES) {
    for (const object of typeObjects(schema, category)) {
      const type: unknown = object.properties?.['type']?.const;
      if (typeof type !== 'string' || !type) continue;
      const key: string = `${category}/${type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      types.push({ category, type, required: (object.required ?? []).filter((name) => name !== 'type') });
    }
  }
  return types;
}

/**
 * A complete configuration holding one skeleton entry of the type: its required fields filled
 * with placeholders (the editor completes the rest), wrapped in a checkable config. Throws when
 * the schema does not declare the type.
 */
export function skeletonConfig(schema: Record<string, unknown>, category: SkeletonCategory, type: string): string {
  const object: SchemaObject | undefined = typeObjects(schema, category).find((o) => o.properties?.['type']?.const === type);
  if (!object) throw new Error(`The installed sing-box does not know the "${type}" ${category.slice(0, -1)} type`);
  const entry: Record<string, unknown> = { type, tag: defaultTag(type) };
  for (const name of object.required ?? []) {
    if (name === 'type' || name in entry) continue;
    entry[name] = placeholder(object.properties?.[name]);
  }
  const config: Record<string, unknown> = { log: { level: 'info' } };
  if (category === 'inbounds') {
    // An inbound alone is not a working config; give it somewhere to send traffic.
    config['inbounds'] = [entry];
    config['outbounds'] = [{ type: 'direct', tag: 'direct' }];
  } else if (category === 'outbounds') {
    config['outbounds'] = [entry];
  } else {
    config['endpoints'] = [entry];
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** The type's candidate objects: schema.properties[category].items (.anyOf/.oneOf), resolving $refs. */
function typeObjects(schema: Record<string, unknown>, category: SkeletonCategory): SchemaObject[] {
  const props: Record<string, unknown> | undefined = (schema['properties'] ?? {}) as Record<string, unknown>;
  const field: Record<string, unknown> | undefined = props?.[category] as Record<string, unknown> | undefined;
  if (!field) return [];
  // The real schemas point items at one shared definition ($defs.Inbound, …); resolve it first.
  return collectCandidates(deref((field['items'] ?? field) as unknown, schema), schema, 0);
}

/**
 * Flattens a schema node into the objects declaring concrete types, following $refs and any
 * nesting of anyOf/oneOf (some types, e.g. Snell, wrap version variants in an extra layer).
 * The depth bound keeps a $ref cycle from looping forever.
 */
function collectCandidates(value: unknown, schema: Record<string, unknown>, depth: number): SchemaObject[] {
  if (depth > 6 || !value || typeof value !== 'object') return [];
  const resolved = deref(value, schema);
  if (!resolved || typeof resolved !== 'object') return [];
  const object: Record<string, unknown> = resolved as Record<string, unknown>;
  const nested: unknown = object['anyOf'] ?? object['oneOf'];
  if (Array.isArray(nested)) {
    return nested.flatMap((candidate) => collectCandidates(candidate, schema, depth + 1));
  }
  return object['properties'] ? [object as SchemaObject] : [];
}

/** Follows a $ref (a JSON pointer) into the schema; other values pass through. */
function deref(value: unknown, schema: Record<string, unknown>): unknown {
  if (!value || typeof value !== 'object') return value;
  const ref: unknown = (value as SchemaObject).$ref;
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return value;
  const parts: string[] = ref.slice(2).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  // "#/$defs/Name" and "#/definitions/Name" start inside the definitions container.
  let target: unknown = schema;
  if (parts[0] === '$defs' || parts[0] === 'definitions') {
    const container: string = parts.shift() as string;
    target = schema[container] ?? schema[container === '$defs' ? 'definitions' : '$defs'];
  }
  for (const part of parts) {
    if (!target || typeof target !== 'object') return undefined;
    target = (target as Record<string, unknown>)[part];
  }
  return target;
}

/** A placeholder value for a required field: its default/first enum entry, else an empty one. */
function placeholder(property: SchemaProperty | undefined): unknown {
  if (!property) return '';
  if (property.default !== undefined) return property.default;
  if (Array.isArray(property.enum) && property.enum.length) return property.enum[0];
  if (typeof property.$ref === 'string') return {};
  switch (property.type) {
    case 'string':
      return '';
    case 'integer':
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'array':
      return [];
    case 'object':
      return {};
    default:
      // anyOf/oneOf without a plain type: an empty object satisfies most option shapes.
      return property['anyOf'] || property['oneOf'] ? {} : '';
  }
}

/** A usable config tag for a type name ("openvpn-client" stays as it is). */
function defaultTag(type: string): string {
  const tag: string = type.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return tag || 'entry';
}