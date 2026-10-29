import { readFileSync } from 'node:fs';
import { checkProposal, type RequestProposal } from '@signal/shared';
import { describe, expect, it } from 'vitest';
import { forClaude } from '../routes/skill-runs.js';
import { checkSchema } from './schema.js';

// The request-work skill's schema (#103) as the daemon will hold it: what claude gets through
// `--json-schema`, and what the daemon checks the answer against before checkProposal.
const read = (path: string) =>
  JSON.parse(
    readFileSync(new URL(`../../../../skills/request-work/${path}`, import.meta.url), 'utf8'),
  );
const SCHEMA = read('result.schema.json');
const good = () => structuredClone(read('examples/pin-projects.json')) as RequestProposal;

/** Schema first, then what only checkProposal can see, as the run will (#105). */
const problems = (v: unknown) => {
  const shape = checkSchema(v, SCHEMA);
  return shape.length ? shape : checkProposal(v as RequestProposal);
};

describe('the RequestProposal schema', () => {
  it('passes the worked example', () => {
    expect(problems(good())).toEqual([]);
  });

  it('refuses a ticket with no impact', () => {
    const p = good() as unknown as { tickets: Record<string, unknown>[] };
    delete p.tickets[1]!.impact;
    expect(problems(p)).toEqual(['$.tickets[1]: is missing impact']);
  });

  it('refuses a level outside low, medium and high, and a field it has no place for', () => {
    const p = good() as unknown as { tickets: Record<string, unknown>[] };
    p.tickets[0]!.complexity = { level: 'tiny', reason: 'one line' };
    p.tickets[0]!.estimate = '2h';
    expect(problems(p)).toEqual([
      '$.tickets[0].complexity.level: is "tiny", not one of "low", "medium", "high"',
      '$.tickets[0]: has no field estimate',
    ]);
  });

  it('passes the shape and leaves cycles and dangling keys to checkProposal', () => {
    const p = good();
    p.tickets[0]!.dependsOn = ['c'];
    p.tickets[1]!.dependsOn = ['a', 'q'];
    expect(checkSchema(p, SCHEMA)).toEqual([]);
    expect(problems(p)).toEqual([
      'tickets[1].dependsOn: no ticket has the key q',
      'tickets: dependency cycle a → c → a',
    ]);
  });

  it('takes each body of work, and nothing else', () => {
    for (const bodyOfWork of ['none', { existing: '#101' }, { existing: 'm8-request-work' }])
      expect(problems({ ...good(), bodyOfWork })).toEqual([]);
    expect(checkSchema({ ...good(), bodyOfWork: 'maybe' }, SCHEMA)).toEqual([
      '$.bodyOfWork: matches none of its anyOf choices',
    ]);
    expect(checkSchema({ ...good(), bodyOfWork: { new: { title: 'x' } } }, SCHEMA)).toHaveLength(1);
  });

  it('takes #n or a key as a dependency, and #n or null as a duplicate', () => {
    const p = good();
    p.tickets[0]!.dependsOn = ['#98'];
    p.tickets[0]!.duplicateOf = '#77';
    expect(problems(p)).toEqual([]);
    p.tickets[0]!.dependsOn = ['98'];
    p.tickets[0]!.duplicateOf = '77';
    expect(checkSchema(p, SCHEMA)).toEqual([
      '$.tickets[0].dependsOn[0]: matches none of its anyOf choices',
      '$.tickets[0].duplicateOf: matches none of its anyOf choices',
    ]);
  });

  // #26: claude's validator refuses the draft 2020-12 `$schema` URI. And every keyword the
  // schema uses must be one checkSchema reads, or the daemon would wave a bad answer through.
  it('reaches claude without $schema, using only keywords the daemon checks', () => {
    const forc = forClaude(SCHEMA);
    expect(JSON.stringify(forc)).not.toContain('2020-12');
    expect(forc).not.toHaveProperty('$id');
    const checked = new Set([
      ...['type', 'const', 'enum', 'properties', 'required', 'additionalProperties', 'items'],
      ...['minItems', 'maxItems', 'minLength', 'maxLength', 'pattern', 'anyOf', '$ref', '$defs'],
      ...['title', 'description'],
    ]);
    const used = new Set<string>();
    const walk = (s: unknown, inProps = false): void => {
      if (Array.isArray(s)) return s.forEach((x) => walk(x));
      if (typeof s !== 'object' || s === null) return;
      for (const [k, v] of Object.entries(s)) {
        if (!inProps) used.add(k);
        if (k === 'const' || k === 'enum') continue;
        walk(v, !inProps && (k === 'properties' || k === '$defs'));
      }
    };
    walk(forc);
    expect([...used].filter((k) => !checked.has(k))).toEqual([]);
  });
});
