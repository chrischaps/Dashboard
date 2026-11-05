import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  CLAIMS_KIT_FILES,
  CLAIMS_KIT_INSTALL_PATH,
  claimsKitPath,
  gapText,
  pullKey,
  SHELL_LABELS,
  type ClaimsKitCommand,
  type ClaimsKitGap,
  type ClaimsKitInstallAnswer,
  type ClaimsKitInstallRefusal,
  type ClaimsKitPending,
  type ClaimsKitShell,
  type ClaimsKitStatus,
} from '@signal/shared';
import { CopyCommand } from '../../../actions/skills/InstallSkill';
import { useSignal } from '../../../store/signal';
import { signalFetch } from '../../../token';
import { Button } from '../../../ui/primitives';
import '../../../actions/actions.css';

/**
 * The repo's claims kit, where its claims show (#216). A fix to `skills/setup-claims` reaches a
 * repo only when the install runs there again; #176's workflow sat unused in Flint for a day
 * while stale claims piled up on its Board. When this repo's copy lacks a piece of Signal's kit,
 * the claimed lane says which, and how to bring it in. Current, or not asked: nothing.
 *
 * #216 offered only a command to copy, so that nothing changed another repo without Chris.
 * #225 adds Install…, because the shell was the obstacle, not the review: after a confirm that
 * says what will change, signald runs the install on a branch in a throwaway worktree and opens
 * a PR. Chris still reads and merges it; Signal never pushes to the default branch. The command
 * stays beside the button for anyone who would rather run it themselves.
 */
export function ClaimsKitNote({ projectId }: { projectId: string }) {
  const { value, refresh, asking } = useClaimsKit(projectId);
  const [opened, setOpened] = useState<number | null>(null);
  // When the install's PR merges, fetch and ask again, so the note goes without a press.
  const watched = opened ?? value?.pending?.n ?? null;
  const merged = useSignal((s) =>
    watched == null ? false : s.state.pulls[pullKey(projectId, watched)]?.state === 'merged',
  );
  useEffect(() => {
    if (merged) refresh(true);
    // Once per merge: `refresh` is a new function each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merged]);
  return value?.projectId === projectId ? (
    <ClaimsKitView
      status={value}
      onCheck={() => refresh(true)}
      checking={asking}
      onOpened={setOpened}
    />
  ) : null;
}

/** The note without the fetch: what signald said about one repo. */
export function ClaimsKitView({
  status,
  onCheck = () => {},
  checking = false,
  onOpened = () => {},
}: {
  status: ClaimsKitStatus;
  onCheck?: () => void;
  checking?: boolean;
  /** An install opened PR #n: the note watches it merge. */
  onOpened?: (n: number) => void;
}) {
  const [shell, setShell] = useShell();
  if (status.kit !== 'behind' && status.kit !== 'missing-workflow') return null;
  const base = status.from?.startsWith('origin/') ? status.from : 'origin’s default branch';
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
      {status.pending ? (
        <p className="board-kit-pending">
          <a href={status.pending.url} target="_blank" rel="noreferrer">
            PR #{status.pending.n}
          </a>{' '}
          brings these in. Review it and merge; the note goes once origin has it.
        </p>
      ) : (
        <InstallKit projectId={status.projectId} base={base} onOpened={onOpened}>
          {status.commands.length > 0 && (
            <details className="board-kit-self">
              <summary>or run it yourself</summary>
              <InstallCommand
                commands={status.commands}
                note={status.commandNote}
                picked={shell}
                onShell={setShell}
                base={
                  status.from === 'working tree' ? 'the default' : (status.from ?? 'the default')
                }
              />
            </details>
          )}
        </InstallKit>
      )}
      <Button variant="ghost" onClick={onCheck} disabled={checking}>
        {checking ? 'fetching origin…' : 'check again'}
      </Button>
    </div>
  );
}

/** Where the Install… press is. */
export type InstallStep =
  | { at: 'idle' }
  | { at: 'confirm' }
  | { at: 'installing' }
  | { at: 'done'; answer: ClaimsKitInstallAnswer }
  | { at: 'error'; text: string; pending?: ClaimsKitPending };

/**
 * Install… (#225): a press opens the confirm, which says what will change; the second press
 * runs it, and the note shows the PR. Escape steps back out of the confirm. `children`, the
 * command to run by hand, shows only beside the button: once there's a confirm or a PR, it's
 * one more thing to read.
 */
function InstallKit({
  projectId,
  base,
  onOpened,
  children,
}: {
  projectId: string;
  base: string;
  onOpened: (n: number) => void;
  children?: ReactNode;
}) {
  const [step, setStep] = useState<InstallStep>({ at: 'idle' });
  const install = async () => {
    setStep({ at: 'installing' });
    try {
      const res = await signalFetch(CLAIMS_KIT_INSTALL_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<ClaimsKitInstallAnswer> &
        Partial<ClaimsKitInstallRefusal>;
      if (res.ok) {
        const answer = body as ClaimsKitInstallAnswer;
        setStep({ at: 'done', answer });
        if (answer.pr) onOpened(answer.pr.n);
      } else
        setStep({
          at: 'error',
          text: body.error ?? `signald answered ${res.status}`,
          pending: body.pending,
        });
    } catch (err) {
      setStep({ at: 'error', text: (err as Error).message });
    }
  };
  return (
    <>
      <InstallKitStep
        step={step}
        base={base}
        onStart={() => setStep({ at: 'confirm' })}
        onInstall={() => void install()}
        onCancel={() => setStep({ at: 'idle' })}
      />
      {(step.at === 'idle' || step.at === 'error') && children}
    </>
  );
}

/** What the confirm says will happen, in order. */
export const installLines = (base: string): string[] => [
  `Makes a claims-kit branch off ${base} in a throwaway worktree. Your checkout’s files and branch stay as they are.`,
  'Runs install.sh there with no options: it brings in the pieces above, refreshes the kit’s hooks in .claude/settings.json and its section of CLAUDE.md, adds the next-issue and close-epic skills where the repo has none, and keeps scripts/issue.conf.',
  `Commits, pushes the branch and opens a PR to ${base.replace(/^origin\//, '')}. Nothing merges until you do.`,
];

/** Install…'s face for each step, without the fetch. */
export function InstallKitStep({
  step,
  base,
  onStart,
  onInstall,
  onCancel,
}: {
  step: InstallStep;
  base: string;
  onStart: () => void;
  onInstall: () => void;
  onCancel: () => void;
}) {
  const confirmRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (step.at === 'confirm')
      confirmRef.current?.querySelector<HTMLButtonElement>('[data-go]')?.focus();
  }, [step.at]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || step.at !== 'confirm') return;
    // Ahead of the project shell's own Esc, which would close the project.
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  };

  if (step.at === 'confirm' || step.at === 'installing') {
    const busy = step.at === 'installing';
    return (
      <div
        className="board-kit-confirm"
        role="alertdialog"
        aria-label="Install the claims kit on a branch?"
        aria-busy={busy}
        ref={confirmRef}
        onKeyDown={onKey}
      >
        <p className="board-kit-q">Install the kit on a branch, and open a PR?</p>
        <ol className="board-kit-plan" data-busy={busy}>
          {installLines(base).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
        <div className="board-kit-do">
          <Button data-go variant="attention" disabled={busy} onClick={onInstall}>
            {busy ? 'Installing…' : 'Install and open PR'}
          </Button>
          {!busy && (
            <Button variant="ghost" onClick={onCancel}>
              <span>
                cancel<span className="key-hint"> · esc</span>
              </span>
            </Button>
          )}
        </div>
        {busy && (
          <p className="board-kit-progress" role="status">
            fetching origin, running install.sh in a worktree, pushing, opening the PR…
          </p>
        )}
      </div>
    );
  }
  if (step.at === 'done') {
    const { answer } = step;
    const files = `${answer.changed.length} file${answer.changed.length === 1 ? '' : 's'}`;
    return (
      <p className="board-kit-opened" role="status">
        {answer.pr ? (
          <>
            ✓ Opened{' '}
            <a href={answer.pr.url} target="_blank" rel="noreferrer">
              PR #{answer.pr.n}
            </a>{' '}
            from <code>{answer.branch}</code>, {files}. Review it and merge; the note goes once
            origin has it.
          </>
        ) : (
          answer.message
        )}
      </p>
    );
  }
  return (
    <div className="board-kit-do">
      <Button
        variant="attention"
        onClick={onStart}
        title="Asks first, then runs install.sh on a new branch and opens a PR"
      >
        Install…
      </Button>
      {step.at === 'error' && (
        <span className="board-kit-error" role="alert">
          {step.text}
          {step.pending && (
            <>
              {' '}
              <a href={step.pending.url} target="_blank" rel="noreferrer">
                PR #{step.pending.n}
              </a>
            </>
          )}
        </span>
      )}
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

/**
 * `GET /api/claims-kit?projectId=`, again when the project changes or `refresh` is called.
 * `refresh(true)` fetches origin first: Signal doesn't on its own, and a merge shows only then.
 */
export function useClaimsKit(projectId: string) {
  const [value, setValue] = useState<ClaimsKitStatus | null>(null);
  const [asked, setAsked] = useState({ n: 0, fetch: false });
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let live = true;
    signalFetch(claimsKitPath(projectId, asked.fetch))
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
  const refresh = (fetch = false) => {
    setAsking(true);
    setAsked((a) => ({ n: a.n + 1, fetch }));
  };
  return { value, asking, refresh };
}
