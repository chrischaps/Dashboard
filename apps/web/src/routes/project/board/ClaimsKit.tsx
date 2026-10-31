import { useEffect, useState } from 'react';
import {
  CLAIMS_KIT_FILES,
  claimsKitPath,
  gapText,
  SHELL_LABELS,
  type ClaimsKitCommand,
  type ClaimsKitGap,
  type ClaimsKitShell,
  type ClaimsKitStatus,
} from '@signal/shared';
import { CopyCommand } from '../../../actions/skills/InstallSkill';
import { signalFetch } from '../../../token';
import { Button } from '../../../ui/primitives';
import '../../../actions/actions.css';

/**
 * The repo's claims kit, where its claims show (#216). A fix to `skills/setup-claims` reaches a
 * repo only when the install runs there again; #176's workflow sat unused in Flint for a day
 * while stale claims piled up on its Board. When this repo's copy lacks a piece of Signal's kit,
 * the claimed lane says which, and the command that brings it in. Signal never runs it: it
 * changes this repo's files, which Chris reviews and commits. Current, or not asked: nothing.
 */
export function ClaimsKitNote({ projectId }: { projectId: string }) {
  const { value, refresh, asking } = useClaimsKit(projectId);
  return value?.projectId === projectId ? (
    <ClaimsKitView status={value} onCheck={refresh} checking={asking} />
  ) : null;
}

/** The note without the fetch: what signald said about one repo. */
export function ClaimsKitView({
  status,
  onCheck = () => {},
  checking = false,
}: {
  status: ClaimsKitStatus;
  onCheck?: () => void;
  checking?: boolean;
}) {
  const [shell, setShell] = useShell();
  if (status.kit !== 'behind' && status.kit !== 'missing-workflow') return null;
  return (
    <div className="act-install board-kit" data-compact="true" role="status">
      <p>
        <b>
          {status.kit === 'missing-workflow'
            ? 'No release-claim workflow here.'
            : 'This repo’s claims kit is behind Signal’s.'}
        </b>{' '}
        {status.from && <span className="label board-kit-from">on {status.from}</span>}
      </p>
      <ul className="board-kit-gaps" aria-label="Missing from the claims kit">
        {status.gaps.map((g) => (
          <li key={g.file}>
            <code>{gapText(g)}</code> · {why(g)}
          </li>
        ))}
      </ul>
      {status.commands.length > 0 && (
        <InstallCommand
          commands={status.commands}
          note={status.commandNote}
          picked={shell}
          onShell={setShell}
          base={status.from === 'working tree' ? 'the default' : (status.from ?? 'the default')}
        />
      )}
      <Button variant="ghost" onClick={onCheck} disabled={checking}>
        {checking ? 'checking…' : 'check again'}
      </Button>
    </div>
  );
}

/**
 * The install, in the shell Chris has open (#224). On Windows signald offers PowerShell, cmd and
 * bash, and a switch picks one; the pick is remembered in this browser. Elsewhere, or on Windows
 * with no Git Bash found, there is one bash line and no switch.
 */
export function InstallCommand({
  commands,
  note,
  picked,
  onShell,
  base,
}: {
  commands: ClaimsKitCommand[];
  note: string | null;
  /** The shell last picked; null, or one signald doesn't offer here: its first. */
  picked: ClaimsKitShell | null;
  onShell: (shell: ClaimsKitShell) => void;
  base: string;
}) {
  const shown = commands.find((c) => c.runsIn === picked) ?? commands[0]!;
  return (
    <>
      <p>On a branch off {base}, run the install, then review what it changes and open a PR:</p>
      {commands.length > 1 && (
        <div className="board-kit-shells" role="radiogroup" aria-label="Shell">
          {commands.map((c) => (
            <label key={c.runsIn} className="board-kit-shell" data-on={c === shown}>
              <input
                type="radio"
                name="claims-kit-shell"
                value={c.runsIn}
                checked={c === shown}
                onChange={() => onShell(c.runsIn)}
              />
              {SHELL_LABELS[c.runsIn]}
            </label>
          ))}
        </div>
      )}
      <CopyCommand command={shown.command} />
      {note && <p className="board-kit-note">{note}</p>}
    </>
  );
}

const SHELL = 'signal.claimsKit.runsIn.v1';

/** The shell last picked in this browser; null: none yet, so signald's first is shown. */
function useShell(): [ClaimsKitShell | null, (shell: ClaimsKitShell) => void] {
  const [shell, setShell] = useState<ClaimsKitShell | null>(() => {
    try {
      const saved = localStorage.getItem(SHELL);
      return saved && saved in SHELL_LABELS ? (saved as ClaimsKitShell) : null;
    } catch {
      return null;
    }
  });
  const pick = (next: ClaimsKitShell) => {
    setShell(next);
    try {
      localStorage.setItem(SHELL, next);
    } catch {
      // Not saved: the pick holds until the page reloads.
    }
  };
  return [shell, pick];
}

/** What each missing piece costs, in the words of the Board it shows on. */
function why(gap: ClaimsKitGap): string {
  if (gap.file === CLAIMS_KIT_FILES.workflow)
    return 'nothing ends a claim when its issue closes, so merged work stays claimed';
  if (gap.file === CLAIMS_KIT_FILES.guard)
    return 'nothing refuses a commit of issue work this session hasn’t claimed';
  if (gap.commands.length)
    return gap.commands.length === 1
      ? 'a command the kit has gained since this copy'
      : 'commands the kit has gained since this copy';
  return 'the claim tool itself is missing';
}

/** `GET /api/claims-kit?projectId=`, again when the project changes or `refresh` is called. */
export function useClaimsKit(projectId: string) {
  const [value, setValue] = useState<ClaimsKitStatus | null>(null);
  const [asked, setAsked] = useState(0);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let live = true;
    signalFetch(claimsKitPath(projectId))
      .then((r) => (r.ok ? (r.json() as Promise<ClaimsKitStatus>) : null))
      // A stale answer for another project never shows on this one's Board.
      .then((s) => live && setValue(s && s.projectId === projectId ? s : null))
      .catch(() => live && setValue(null))
      .finally(() => live && setAsking(false));
    return () => {
      live = false;
    };
  }, [projectId, asked]);
  // Asking is set where the ask starts, not in the effect: a check again greys its button.
  const refresh = () => {
    setAsking(true);
    setAsked((n) => n + 1);
  };
  return { value, asking, refresh };
}
