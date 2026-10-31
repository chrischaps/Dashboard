import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { claimsKitPath, gapText, type ClaimsKitStatus } from '@signal/shared';
import { ClaimsKitNote, ClaimsKitView } from './ClaimsKit';

const COMMAND = 'bash "C:/dev/Dashboard/skills/setup-claims/install.sh" "C:/dev/Flint"';

const kit = (over: Partial<ClaimsKitStatus>): ClaimsKitStatus => ({
  projectId: 'chris/flint',
  kit: 'current',
  from: 'origin/main',
  gaps: [],
  command: null,
  ...over,
});

const view = (status: ClaimsKitStatus) => renderToStaticMarkup(<ClaimsKitView status={status} />);

// #216: the claimed lane says when this repo's claims kit lacks a piece of Signal's.
describe('the claims kit on the Board', () => {
  it('behind: names each missing piece, what it costs, and the one command', () => {
    const html = view(
      kit({
        kit: 'behind',
        gaps: [
          { file: 'scripts/issue.sh', commands: ['reap', 'merged'] },
          { file: '.github/workflows/release-claim.yml', commands: [] },
        ],
        command: COMMAND,
      }),
    );
    expect(html).toContain('This repo’s claims kit is behind Signal’s');
    expect(html).toContain('on origin/main');
    expect(html).toContain('scripts/issue.sh lacks reap, merged');
    expect(html).toContain('no .github/workflows/release-claim.yml');
    expect(html).toContain('merged work stays claimed');
    expect(html).toContain(COMMAND.replaceAll('"', '&quot;'));
    expect(html).toContain('check again');
  });

  it('missing-workflow: says so in its own words', () => {
    const html = view(
      kit({
        kit: 'missing-workflow',
        gaps: [{ file: '.github/workflows/release-claim.yml', commands: [] }],
        command: COMMAND,
      }),
    );
    expect(html).toContain('No release-claim workflow here');
    expect(html).not.toContain('is behind');
  });

  it('a repo at the current kit, one that claims another way, or an unknown kit: nothing', () => {
    for (const k of ['current', 'none', 'unknown'] as const) expect(view(kit({ kit: k }))).toBe('');
  });

  it('says nothing until signald answers', () => {
    expect(renderToStaticMarkup(<ClaimsKitNote projectId="chris/flint" />)).toBe('');
  });

  it('asks by project, encoded', () => {
    expect(claimsKitPath('chris/flint')).toBe('/api/claims-kit?projectId=chris%2Fflint');
    expect(gapText({ file: 'scripts/issue-guard.sh', commands: [] })).toBe(
      'no scripts/issue-guard.sh',
    );
  });
});
