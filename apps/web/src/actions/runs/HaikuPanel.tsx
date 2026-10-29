import type { SkillPanelProps } from '../seams';
import { JsonPanel } from '../JsonPanel';
import './runs.css';

/** `.claude/skills/status-haiku/result.schema.json`, as the daemon has already checked it. */
interface StatusHaiku {
  title: string;
  lines: { text: string; syllables: number }[];
  kigo: string;
  mood: 'calm' | 'bright' | 'stormy' | 'hushed';
}

const TARGET = [5, 7, 5];

/**
 * The panel for `status-haiku`, the repo's test skill for #26: the three lines set like a
 * poem, each with its syllables as a row of beads against the 5-7-5 it aims for, the season
 * word lit where it falls, and the mood as the panel's tint. Text only, never markup.
 */
export function HaikuPanel(props: SkillPanelProps) {
  const haiku = asHaiku(props.result);
  if (!haiku) return <JsonPanel {...props} />;
  const kigo = haiku.kigo.trim().toLowerCase();
  return (
    <figure className="haiku" data-mood={haiku.mood} aria-label={`Haiku: ${haiku.title}`}>
      <figcaption className="haiku-title">{haiku.title}</figcaption>
      <ol className="haiku-lines">
        {haiku.lines.map((line, i) => {
          const want = TARGET[i] ?? line.syllables;
          return (
            <li key={i} className="haiku-line" style={{ animationDelay: `${i * 140}ms` }}>
              <span className="haiku-text">{withKigo(line.text, kigo)}</span>
              <span
                className="haiku-beads"
                data-off={line.syllables !== want || undefined}
                title={`${line.syllables} syllables, ${want} wanted`}
              >
                {Array.from({ length: Math.max(line.syllables, want) }, (_, b) => (
                  <i
                    key={b}
                    data-kind={b < line.syllables ? (b < want ? 'on' : 'over') : 'missing'}
                  />
                ))}
                <b>{line.syllables}</b>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="haiku-foot label">
        kigo · <span className="haiku-kigo">{haiku.kigo}</span> &nbsp; mood · {haiku.mood} &nbsp;{' '}
        {haiku.lines.map((l) => l.syllables).join('-')}
      </p>
    </figure>
  );
}

function asHaiku(v: unknown): StatusHaiku | null {
  const h = v as StatusHaiku | null;
  return h && typeof h.title === 'string' && Array.isArray(h.lines) && typeof h.kigo === 'string'
    ? h
    : null;
}

/** The line, with the season word wrapped so it can glow; plain text when it isn't there. */
function withKigo(text: string, kigo: string) {
  const at = kigo ? text.toLowerCase().indexOf(kigo) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="haiku-kigo">{text.slice(at, at + kigo.length)}</mark>
      {text.slice(at + kigo.length)}
    </>
  );
}
