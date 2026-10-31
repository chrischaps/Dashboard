import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  claimsKitPath,
  gapText,
  type ClaimsKitCommand,
  type ClaimsKitShell,
  type ClaimsKitStatus,
} from '@signal/shared';
import { ClaimsKitNote, ClaimsKitView, InstallCommand } from './ClaimsKit';

const COMMAND = 'bash "C:/dev/Dashboard/skills/setup-claims/install.sh" "C:/dev/Flint"';
const BASH_EXE = 'C:\\Program Files\\Git\\bin\\bash.exe';
const WINDOWS: ClaimsKitCommand[] = [
  {
    runsIn: 'powershell',
    command: `& '${BASH_EXE}' 'C:/dev/Dashboard/skills/setup-claims/install.sh' 'C:/dev/Flint'`,
  },
  {
    runsIn: 'cmd',
    command: `"${BASH_EXE}" "C:/dev/Dashboard/skills/setup-claims/install.sh" "C:/dev/Flint"`,
  },
  { runsIn: 'bash', command: COMMAND },
];
const GAPS = [{ file: '.github/workflows/release-claim.yml', commands: [] }];

/** As React writes text and attributes into markup. */
const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');

/** A status; a `command` given alone is offered as the one bash line, as on macOS. */
const kit = (over: Partial<ClaimsKitStatus>): ClaimsKitStatus => ({
  projectId: 'chris/flint',
  kit: 'current',
  from: 'origin/main',
  gaps: [],
  command: null,
  commands: over.command ? [{ runsIn: 'bash', command: over.command }] : [],
  commandNote: null,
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

  it('on Windows: a PowerShell / cmd / bash switch, PowerShell’s line first (#224)', () => {
    const html = view(kit({ kit: 'behind', gaps: GAPS, command: COMMAND, commands: WINDOWS }));
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Shell"');
    for (const label of ['PowerShell', 'cmd', 'bash']) expect(html).toContain(`>${label}</label>`);
    expect(html).toContain(esc(WINDOWS[0]!.command));
    expect(html).not.toContain(esc(WINDOWS[1]!.command));
    expect(html).toContain(
      'data-on="true"><input type="radio" name="claims-kit-shell" checked="" value="powershell"/>',
    );
  });

  it('the switch shows the line for the shell picked', () => {
    const at = (shell: ClaimsKitShell) =>
      renderToStaticMarkup(
        <InstallCommand
          commands={WINDOWS}
          note={null}
          picked={shell}
          onShell={() => {}}
          base="origin/main"
        />,
      );
    expect(at('cmd')).toContain(esc(WINDOWS[1]!.command));
    expect(at('cmd')).toContain('checked="" value="cmd"');
    expect(at('bash')).toContain(esc(COMMAND));
    expect(at('bash')).not.toContain(esc(WINDOWS[0]!.command));
  });

  it('one shell (macOS, Linux, or Windows without Git Bash): no switch, and the note', () => {
    const html = view(
      kit({
        kit: 'behind',
        gaps: GAPS,
        command: COMMAND,
        commands: [{ runsIn: 'bash', command: COMMAND }],
        commandNote: "Signal can't find Git Bash here",
      }),
    );
    expect(html).not.toContain('radiogroup');
    expect(html).toContain(esc(COMMAND));
    expect(html).toContain('can&#x27;t find Git Bash');
  });

  it('asks by project, encoded', () => {
    expect(claimsKitPath('chris/flint')).toBe('/api/claims-kit?projectId=chris%2Fflint');
    expect(gapText({ file: 'scripts/issue-guard.sh', commands: [] })).toBe(
      'no scripts/issue-guard.sh',
    );
  });
});
