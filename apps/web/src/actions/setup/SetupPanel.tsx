import { useCallback, useEffect, useId, useState } from 'react';
import type { FormEvent, MouseEvent, ReactNode } from 'react';
import {
  SETUP_TOOLS_PATH,
  type RootFolder,
  type SetupError,
  type SetupField,
  type SetupStatus,
  type SetupTool,
} from '@signal/shared';
import { signalFetch } from '../../token';
import { Pane } from '../../ui/Pane';
import { Button } from '../../ui/primitives';
import { useSetup } from './setup';
import './setup.css';

/** Set up Signal, over everything, from the command bar and wherever a folder is missing. */
export function SetupSlot() {
  const open = useSetup((s) => s.open);
  const load = useSetup((s) => s.load);
  useEffect(() => void load(), [load]);
  return open ? <SetupDialog /> : null;
}

function SetupDialog() {
  const close = useCallback(() => useSetup.getState().setOpen(false), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [close]);
  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) close();
  };
  return (
    <div className="setup-over" role="presentation" onMouseDown={backdrop}>
      <div className="setup-dialog" role="dialog" aria-modal="true" aria-label="Set up Signal">
        <Setup onDone={close} />
      </div>
    </div>
  );
}

/** The Field before it holds anything: the same form, in the space the projects will take. */
export function FirstRun() {
  return (
    <div className="setup-first">
      <Setup first />
    </div>
  );
}

function Setup({ first, onDone }: { first?: boolean; onDone?: () => void }) {
  const status = useSetup((s) => s.status);
  const load = useSetup((s) => s.load);
  const [tools, setTools] = useState<SetupTool[] | null>(null);
  const look = useCallback(
    () =>
      signalFetch(SETUP_TOOLS_PATH)
        .then((res) => (res.ok ? (res.json() as Promise<SetupTool[]>) : []))
        .catch(() => [])
        .then(setTools),
    [],
  );
  // Folders come and go while Signal runs, so each opening counts them again.
  useEffect(() => {
    void load();
    void look();
  }, [load, look]);

  return (
    <Pane
      title={first ? 'Welcome to Signal' : 'Set up Signal'}
      meta={first ? 'each of your repos becomes a pane here' : 'this machine'}
      className="setup-pane"
      footer={
        <span className="label setup-foot">
          <span>
            kept in <code>~/.signal/config.local.json</code>
          </span>
          {onDone && (
            <button type="button" className="setup-link" onClick={onDone}>
              close
            </button>
          )}
        </span>
      }
    >
      {status ? (
        <SetupForm
          status={status}
          tools={tools}
          first={first}
          onLook={() => {
            setTools(null);
            void look();
          }}
          onSaved={onDone}
        />
      ) : (
        <span className="setup-note">Reading…</span>
      )}
    </Pane>
  );
}

/** The form, as a function of what signald said. Exported for tests. */
export function SetupForm({
  status,
  tools,
  first,
  onLook,
  onSaved,
}: {
  status: SetupStatus;
  tools: SetupTool[] | null;
  first?: boolean;
  onLook(): void;
  onSaved?: () => void;
}) {
  const save = useSetup((s) => s.save);
  // Folders typed here, and every folder's tick; what signald knows stays in `status`.
  const [typed, setTyped] = useState<string[]>([]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState('');
  const [vault, setVault] = useState(status.vault?.path ?? '');
  const [pages, setPages] = useState(status.presentations?.path ?? '');
  const [saving, setSaving] = useState(false);
  const [wrong, setWrong] = useState<SetupError | null>(null);
  const [looked, setLooked] = useState(false);

  // On a first run a folder that isn't there was only Signal's guess, so it isn't worth a line.
  const known = [...status.roots.filter((r) => r.exists || !first), ...status.suggested];
  const folders: (RootFolder | { path: string; repos: null })[] = [
    ...known,
    ...typed
      .filter((path) => !known.some((r) => r.path === path))
      .map((path) => ({ path, repos: null })),
  ];
  // A folder that isn't there is worth unticking for you: signald would refuse it.
  const on = (path: string) =>
    picked[path] ?? (typed.includes(path) || known.some((r) => r.path === path && r.exists));
  const roots = folders.map((f) => f.path).filter(on);

  const add = () => {
    const path = adding.trim();
    if (!path) return;
    setTyped((t) => (t.includes(path) ? t : [...t, path]));
    setPicked((p) => ({ ...p, [path]: true }));
    setAdding('');
    setWrong(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    // A folder typed and not yet added is meant.
    const last = adding.trim();
    const all = last && !roots.includes(last) ? [...roots, last] : roots;
    setSaving(true);
    const error = await save({
      roots: all,
      vault: vault.trim() || null,
      presentations: pages.trim() || null,
    });
    setSaving(false);
    setWrong(error);
    if (error) return;
    setTyped([]);
    setAdding('');
    setLooked(true);
    onSaved?.();
  };

  const none = useSetup.getState().status?.roots.every((r) => r.repos === 0);
  return (
    <form className="setup" onSubmit={(e) => void submit(e)}>
      {status.problems.map((p) => (
        <p key={p} className="setup-wrong" role="alert">
          {p}
        </p>
      ))}

      <Part title="Where your repos live">
        {folders.length > 0 ? (
          <ul className="setup-roots">
            {folders.map((f) => (
              <li key={f.path}>
                <label data-on={on(f.path) || undefined}>
                  <input
                    type="checkbox"
                    checked={on(f.path)}
                    onChange={(e) => setPicked((p) => ({ ...p, [f.path]: e.target.checked }))}
                  />
                  <span className="setup-path">{f.path}</span>
                  <Repos folder={f} />
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="setup-note">
            Signal looked in the usual places and found no git repos. Which folder holds yours?
          </p>
        )}
        <div className="setup-add">
          <input
            type="text"
            aria-label="Another folder"
            placeholder="another folder, like ~/work"
            value={adding}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !adding.trim()) return;
              e.preventDefault();
              add();
            }}
          />
          <button type="button" className="setup-link" onClick={add} disabled={!adding.trim()}>
            add
          </button>
        </div>
        <Wrong error={wrong} field="roots" />
        {looked && !wrong && none && (
          <p className="setup-wrong" role="status">
            No git repos sit directly in those folders. Choose the folder that holds them, one level
            up from each.
          </p>
        )}
      </Part>

      <Part title="What Signal runs">
        {tools === null ? (
          <p className="setup-note">Looking…</p>
        ) : (
          <>
            <ul className="setup-tools">
              {tools.map((t) => (
                <Tool key={t.name} tool={t} />
              ))}
            </ul>
            {tools.some((t) => t.state !== 'ok') && (
              <button type="button" className="setup-link" onClick={onLook}>
                look again
              </button>
            )}
          </>
        )}
      </Part>

      <Part title="What finished work leaves behind" aside="optional">
        <p className="setup-note">
          Give a folder, and each agent you launch is asked to leave something there when it’s done.
          Leave one empty and nobody asks.
        </p>
        <Folder
          label="Notes"
          hint="Markdown, like an Obsidian vault. Signal ties each note to the issues it names."
          placeholder="~/Documents/Notes"
          value={vault}
          missing={status.vault?.path === vault && !status.vault.exists}
          onChange={setVault}
        />
        <Wrong error={wrong} field="vault" />
        <Folder
          label="Presentations"
          hint="A page per change, shown beside its pull request."
          placeholder="~/Documents/Presentations"
          value={pages}
          missing={status.presentations?.path === pages && !status.presentations.exists}
          onChange={setPages}
        />
        <Wrong error={wrong} field="presentations" />
      </Part>

      {wrong && !wrong.field && (
        <p className="setup-wrong" role="alert">
          {wrong.error}
        </p>
      )}
      <Button type="submit" disabled={saving || (roots.length === 0 && !adding.trim())}>
        {saving ? 'looking…' : 'Save and look'}
      </Button>
    </form>
  );
}

function Part({ title, aside, children }: { title: string; aside?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="setup-part" aria-labelledby={id}>
      <h3 id={id}>
        {title}
        {aside && <span className="label">{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

const MOST_PANES = 16;

/** How many repos a folder holds, drawn as the panes they'll be. */
function Repos({ folder }: { folder: RootFolder | { path: string; repos: null } }) {
  if (folder.repos === null) return <span className="setup-count">counted when you save</span>;
  if (!folder.exists)
    return (
      <span className="setup-count" data-missing>
        not there
      </span>
    );
  const n = folder.repos;
  return (
    <span className="setup-count">
      <span className="setup-panes" aria-hidden="true">
        {Array.from({ length: Math.min(n, MOST_PANES) }, (_, i) => (
          <i key={i} />
        ))}
      </span>
      {n === 0 ? 'no repos' : `${n} ${n === 1 ? 'repo' : 'repos'}`}
    </span>
  );
}

const TOOL: Record<SetupTool['name'], { what: string; get: string }> = {
  git: { what: 'your repos and worktrees', get: 'https://git-scm.com/downloads' },
  gh: { what: 'issues, pull requests and CI', get: 'https://cli.github.com' },
  claude: { what: 'agents and their sessions', get: 'https://code.claude.com/docs' },
};

function Tool({ tool }: { tool: SetupTool }) {
  const { what, get } = TOOL[tool.name];
  return (
    <li data-state={tool.state}>
      <span aria-hidden="true">{tool.state === 'ok' ? '●' : '◆'}</span>
      <b>{tool.name}</b>
      <span className="setup-tool-said">
        {tool.state === 'ok' && `${what}${tool.said ? ` · ${tool.said}` : ''}`}
        {tool.state === 'signed-out' && (
          <>
            not signed in: run <code>gh auth login</code> in a terminal, for {what}
          </>
        )}
        {tool.state === 'missing' && (
          <>
            not found ·{' '}
            <a href={get} target="_blank" rel="noreferrer">
              get it ↗
            </a>{' '}
            and restart Signal, for {what}
          </>
        )}
      </span>
    </li>
  );
}

function Folder({
  label,
  hint,
  placeholder,
  value,
  missing,
  onChange,
}: {
  label: string;
  hint: string;
  placeholder: string;
  value: string;
  missing?: boolean;
  onChange(value: string): void;
}) {
  const id = useId();
  return (
    <div className="setup-folder">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        placeholder={placeholder}
        value={value}
        spellCheck={false}
        autoComplete="off"
        aria-describedby={`${id}-hint`}
        onChange={(e) => onChange(e.target.value)}
      />
      <span id={`${id}-hint`} className="setup-note" data-missing={missing || undefined}>
        {missing ? 'This folder isn’t there now.' : hint}
      </span>
    </div>
  );
}

function Wrong({ error, field }: { error: SetupError | null; field: SetupField }) {
  return error?.field === field ? (
    <p className="setup-wrong" role="alert">
      {error.error}
    </p>
  ) : null;
}
