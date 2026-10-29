/**
 * Checks a skill's JSON result against its `dashboard.schema` (#26). Claude already validates
 * structured output against `--json-schema`, but a skill can still hand back something else
 * (a model that gave up, a schema claude couldn't use), and the panel must not trust it.
 *
 * Not a full JSON Schema implementation, and no dependency: the keywords skill schemas use
 * (`sweep`'s among them). `type`, `const`, `enum`, `properties`, `required`,
 * `additionalProperties`, `items`, `minItems`/`maxItems`, `minLength`/`maxLength`, `pattern`,
 * `minimum`/`maximum`, `allOf`/`anyOf`/`oneOf`, `if`/`then`/`else`, `not`, and local `$ref`s
 * (`#/$defs/…`). Anything
 * else (`format`, `$schema`, descriptions) is ignored, so an unknown keyword never fails a
 * result. Returns one line per problem, each starting with where it is (`$.items[2].verdict`).
 *
 * skills/request-work/scripts/schema.ts is a copy, kept identical by a test, so the skill can
 * check its own answer where no daemon runs (#105).
 */
export function checkSchema(value: unknown, schema: unknown, max = 20): string[] {
  const problems: string[] = [];
  const root = schema;
  const walk = (v: unknown, s: unknown, at: string, depth: number): void => {
    if (problems.length >= max) return;
    if (s === true || s === undefined) return;
    if (s === false) return void problems.push(`${at}: is not allowed`);
    if (!isRecord(s)) return;
    if (depth > 64) return void problems.push(`${at}: the schema nests too deep`);

    if (typeof s.$ref === 'string') {
      const target = resolveRef(root, s.$ref);
      if (target === undefined) problems.push(`${at}: the schema's $ref ${s.$ref} is not there`);
      else walk(v, target, at, depth + 1);
    }

    if (s.type !== undefined) {
      const types = Array.isArray(s.type) ? s.type.map(String) : [String(s.type)];
      if (!types.some((t) => isType(v, t)))
        return void problems.push(`${at}: is ${typeOf(v)}, not ${types.join(' or ')}`);
    }
    if ('const' in s && !same(v, s.const))
      problems.push(`${at}: is ${short(v)}, not ${short(s.const)}`);
    if (Array.isArray(s.enum) && !s.enum.some((e) => same(v, e)))
      problems.push(`${at}: is ${short(v)}, not one of ${s.enum.map(short).join(', ')}`);

    if (typeof v === 'string') {
      if (typeof s.minLength === 'number' && [...v].length < s.minLength)
        problems.push(`${at}: is shorter than ${s.minLength}`);
      if (typeof s.maxLength === 'number' && [...v].length > s.maxLength)
        problems.push(`${at}: is longer than ${s.maxLength}`);
      if (typeof s.pattern === 'string' && !safeTest(s.pattern, v))
        problems.push(`${at}: does not match ${s.pattern}`);
    }
    if (typeof v === 'number') {
      if (typeof s.minimum === 'number' && v < s.minimum)
        problems.push(`${at}: ${v} is under ${s.minimum}`);
      if (typeof s.maximum === 'number' && v > s.maximum)
        problems.push(`${at}: ${v} is over ${s.maximum}`);
    }
    if (Array.isArray(v)) {
      if (typeof s.minItems === 'number' && v.length < s.minItems)
        problems.push(`${at}: has ${v.length} items, fewer than ${s.minItems}`);
      if (typeof s.maxItems === 'number' && v.length > s.maxItems)
        problems.push(`${at}: has ${v.length} items, more than ${s.maxItems}`);
      if (s.items !== undefined && !Array.isArray(s.items))
        v.forEach((item, i) => walk(item, s.items, `${at}[${i}]`, depth + 1));
    }
    if (isRecord(v)) {
      const props = isRecord(s.properties) ? s.properties : {};
      if (Array.isArray(s.required))
        for (const key of s.required)
          if (typeof key === 'string' && !Object.hasOwn(v, key))
            problems.push(`${at}: is missing ${key}`);
      for (const [key, item] of Object.entries(v)) {
        if (Object.hasOwn(props, key)) walk(item, props[key], `${at}.${key}`, depth + 1);
        else if (s.additionalProperties === false) problems.push(`${at}: has no field ${key}`);
        else if (isRecord(s.additionalProperties))
          walk(item, s.additionalProperties, `${at}.${key}`, depth + 1);
      }
    }

    if (Array.isArray(s.allOf)) for (const sub of s.allOf) walk(v, sub, at, depth + 1);
    const holds = (sub: unknown) => checkSchema(v, withDefs(root, sub), 1).length === 0;
    const passing = (subs: unknown[]) => subs.filter(holds).length;
    // Sweep's invariants are conditional: if it's a worktree marked safe, then nothing is in it.
    if (s.if !== undefined) {
      const branch = holds(s.if) ? s.then : s.else;
      if (branch !== undefined) walk(v, branch, at, depth + 1);
    }
    if (s.not !== undefined && holds(s.not)) problems.push(`${at}: matches what its not forbids`);
    if (Array.isArray(s.anyOf) && passing(s.anyOf) === 0)
      problems.push(`${at}: matches none of its anyOf choices`);
    if (Array.isArray(s.oneOf)) {
      const n = passing(s.oneOf);
      if (n !== 1) problems.push(`${at}: matches ${n} of its oneOf choices, not exactly 1`);
    }
  };
  walk(value, schema, '$', 0);
  return problems;
}

/** `#/$defs/Disk` → that part of the root schema; undefined for anything not local. */
function resolveRef(root: unknown, ref: string): unknown {
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) return undefined;
  let at: unknown = root;
  for (const raw of ref.slice(2).split('/')) {
    const key = decodeURIComponent(raw).replaceAll('~1', '/').replaceAll('~0', '~');
    if (!isRecord(at) || !Object.hasOwn(at, key)) return undefined;
    at = at[key];
  }
  return at;
}

/** A sub-schema that can still reach the root's `$defs` when checked on its own. */
function withDefs(root: unknown, sub: unknown): unknown {
  if (!isRecord(root) || !isRecord(sub)) return sub;
  return { ...pick(root, ['$defs', 'definitions']), ...sub };
}

function pick(o: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]));
}

function isType(v: unknown, t: string): boolean {
  switch (t) {
    case 'null':
      return v === null;
    case 'array':
      return Array.isArray(v);
    case 'object':
      return isRecord(v);
    case 'integer':
      return Number.isInteger(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'string':
    case 'boolean':
      return typeof v === t;
    default:
      return true;
  }
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'an array';
  if (typeof v === 'object') return 'an object';
  return `a ${typeof v}`;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function short(v: unknown): string {
  const text = JSON.stringify(v) ?? String(v);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

function safeTest(pattern: string, v: string): boolean {
  try {
    return new RegExp(pattern, 'u').test(v);
  } catch {
    return true;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
