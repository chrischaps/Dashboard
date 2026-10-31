import { useEffect, useState, type ReactNode } from 'react';
import {
  CARRIED_SKILL_GIST,
  CARRIED_SKILLS_PATH,
  carriedSkillCommand,
  carriedSkillInstallPath,
  type CarriedSkillInstalled,
  type CarriedSkillName,
  type CarriedSkillStatus,
  type Skill,
} from '@signal/shared';
import { signalFetch } from '../../token';
import { Button } from '../../ui/primitives';
import '../actions.css';

/**
 * The skills Signal carries in `skills/` (#156), said where a feature finds one missing: the
 * Request Work pane, the Field's skills, Issue focus's memo. Signal copies its own folder in
 * one click; where it has none to copy, the command to run in a checkout of the repo.
 *
 * `status` is that skill's line of `GET /api/skills/carried` (or the Request Work status,
 * which carries the same fields), null while it's asked. `onInstalled` gets the line the
 * install said, to keep once this note is gone, and asks again.
 */
export function SkillMissing({
  name,
  status,
  onInstalled,
  compact,
}: {
  name: CarriedSkillName;
  status: Omit<CarriedSkillStatus, 'name'> | null;
  onInstalled: (said: string, update: boolean) => void;
  /** In a side column: a tighter note. */
  compact?: boolean;
}) {
  const { install, installing, said } = useInstall(name, onInstalled);
  // Copied, and the skills collector hasn't seen it yet: a moment, not a missing skill.
  if (status && status.installed !== 'none')
    return (
      <p className="label act-install-said" role="status">
        {said ?? `skills/${name} is in ~/.claude/skills; Signal finds it in a moment`}
      </p>
    );
  return (
    <div className="act-install" data-compact={compact || undefined} role="status">
      <p>
        <b>The {name} skill isn’t installed.</b> {CARRIED_SKILL_GIST[name]}{' '}
        {status?.installable
          ? `Signal carries a copy in skills/${name}.`
          : `Copy skills/${name} from chrischaps/Dashboard into ~/.claude/skills.`}
      </p>
      {status?.installable ? (
        <Button variant="ghost" onClick={() => void install(false)} disabled={installing}>
          {installing ? 'installing…' : 'install to ~/.claude/skills'}
        </Button>
      ) : (
        status && <CopyCommand command={carriedSkillCommand(name)} />
      )}
      {said && <p className="label act-install-said">{said}</p>}
    </div>
  );
}

/**
 * The installed copy is older than Signal's (#101). The skill still runs, as that older copy
 * does; the update is offered, never forced, and the old copy is kept. `children` says what
 * running the older one means here.
 */
export function SkillBehind({
  name,
  status,
  onInstalled,
  children,
  compact,
}: {
  name: CarriedSkillName;
  status: Omit<CarriedSkillStatus, 'name'>;
  onInstalled: (said: string, update: boolean) => void;
  children?: ReactNode;
  compact?: boolean;
}) {
  const { install, installing, said } = useInstall(name, onInstalled);
  const n = status.behind.length;
  return (
    <div
      className="act-install"
      data-behind="true"
      data-compact={compact || undefined}
      role="status"
    >
      <p>
        <b>The installed {name} skill is behind Signal’s.</b> In ~/.claude/skills,{' '}
        {n === 1 ? 'one file differs' : `${n} files differ`} ({status.behind.slice(0, 3).join(', ')}
        {n > 3 ? ', …' : ''}). {children}
      </p>
      <Button variant="ghost" onClick={() => void install(true)} disabled={installing}>
        {installing ? 'updating…' : 'update from Signal’s copy'}
      </Button>
      {said && <p className="label act-install-said">{said}</p>}
    </div>
  );
}

/**
 * A carried skill where its feature lives (#156): missing, the note and the install; installed
 * globally but behind Signal's, the update; otherwise nothing, or what the last install said.
 * `skill` is the one the feature would run, as the registry has it. Signald is asked about it
 * only while there's something to say: the skill is missing, or it's the global copy.
 */
export function CarriedSkillNote({
  name,
  skill,
  compact,
}: {
  name: CarriedSkillName;
  skill: Pick<Skill, 'id' | 'source'> | null;
  compact?: boolean;
}) {
  const ask = !skill || skill.source === 'global';
  const carried = useCarriedSkills(ask, skill?.id ?? null);
  const [said, setSaid] = useState<string | null>(null);
  // A new skill's button is its own confirmation; an update says where the old copy went.
  const installed = (line: string, update: boolean) => {
    if (update) setSaid(line);
    carried.refresh();
  };
  const status = carried.value?.[name] ?? null;
  // Until signald answers, nothing: a note that flickers in and out reads as alarm.
  if (!skill && status)
    return <SkillMissing name={name} status={status} onInstalled={installed} compact={compact} />;
  if (skill?.source === 'global' && status?.installed === 'behind')
    return (
      <SkillBehind name={name} status={status} onInstalled={installed} compact={compact}>
        What runs here is that older copy.
      </SkillBehind>
    );
  return said ? (
    <p className="label act-install-said" role="status">
      {said}
    </p>
  ) : null;
}

/** `POST /api/skills/carried/:name/install`, and what came of it in a line. */
export function useInstall(
  name: CarriedSkillName,
  onInstalled: (said: string, update: boolean) => void,
) {
  const [installing, setInstalling] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const install = async (update: boolean) => {
    setInstalling(true);
    setSaid(null);
    try {
      const res = await signalFetch(carriedSkillInstallPath(name), {
        method: 'POST',
        ...(update
          ? { headers: { 'content-type': 'application/json' }, body: '{"update":true}' }
          : {}),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<CarriedSkillInstalled> & {
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? `signald said ${res.status}`);
      const line = update
        ? `updated ${body.path}; the old copy is kept at ${body.keptAt}`
        : `installed to ${body.path}; it appears here in a moment`;
      setSaid(line);
      onInstalled(line, update);
    } catch (e) {
      setSaid(e instanceof Error ? e.message : String(e));
    } finally {
      setInstalling(false);
    }
  };
  return { install, installing, said };
}

/**
 * `GET /api/skills/carried`, by name: asked while `ask` is true (something is missing), again
 * whenever `key` changes and after an install. Null while asked, or if signald can't say.
 */
export function useCarriedSkills(ask: boolean, key: unknown = null) {
  const [value, setValue] = useState<Partial<Record<CarriedSkillName, CarriedSkillStatus>> | null>(
    null,
  );
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!ask) return;
    let live = true;
    signalFetch(CARRIED_SKILLS_PATH)
      .then((r) => (r.ok ? (r.json() as Promise<CarriedSkillStatus[]>) : null))
      .then((all) => live && setValue(all && Object.fromEntries(all.map((s) => [s.name, s]))))
      .catch(() => live && setValue(null));
    return () => {
      live = false;
    };
  }, [ask, key, asked]);
  return { value, refresh: () => setAsked((n) => n + 1) };
}

/** A command Signal leaves to you (a skill it can't copy, a repo's claims kit, #216), one click to the clipboard. */
export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  };
  return (
    <span className="act-install-cmd">
      <code className="act-cmd">{command}</code>
      <Button variant="ghost" onClick={() => void copy()}>
        {copied === 'yes' ? 'copied ✓' : copied === 'no' ? 'select it to copy' : 'copy'}
      </Button>
    </span>
  );
}
