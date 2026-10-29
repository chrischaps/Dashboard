import { useState } from 'react';
import type { Issue, Session } from '@signal/shared';
import { PANE_DEPTHS, PANE_SIZES, type PaneDepth } from '../ui/encodings';
import { Pane } from '../ui/Pane';
import { Button, Chip, Sparkline, Trace } from '../ui/primitives';
import { fitActivity } from './field/fit';
import { TracesView } from './field/Traces';
import { ProjectMeta } from './field/ProjectPane';
import './Kitchen.css';
import './Field.css';

// Sample data, taken from the D-Glass mock-up so the two can be compared side by side.
const SIZE_SAMPLES = {
  xs: { title: 'Seoul', count: 0, meta: '13 days' },
  s: { title: 'Windowsill', count: 10, meta: '9 days' },
  m: { title: 'Terrarium', count: 18, meta: '8 days' },
  l: { title: 'Soba', count: 38, meta: 'main · ci ✓' },
  xl: { title: 'The Capitol', count: 69, meta: 'master · ci ✓ · 8h' },
} as const;

const DEPTH_AGE: Record<PaneDepth, string> = {
  0: 'touched today',
  1: '2 days',
  2: '6 days',
  3: '13 days',
};

const WEEKS = {
  capitol: [0, 0, 0, 0, 0, 4, 26, 22],
  soba: [0, 0, 0, 0, 4, 21, 26, 6],
  steady: [6, 9, 7, 11, 8, 10, 12, 9],
  quiet: [3, 1, 0, 0, 0, 0, 0, 0],
};

// The busiest project #130 asked every size to hold: three agents working, eleven idle, eight
// claims and a long last commit.
const BUSY_TRACES = [
  [68, 'Draft a decision memo from Issue focus'],
  [120, 'review the request resolution'],
  [130, 'small panes overflow'],
].map(([n, name], i): Session => ({
  sessionId: `busy-${i}`,
  pid: null,
  projectId: 'kitchen/busy',
  cwd: '',
  kind: 'background',
  name: name as string,
  status: 'working',
  issueN: n as number,
  rssBytes: 0,
  startedAt: '2026-10-29T08:00:00Z',
  seenAt: '2026-10-29T08:00:00Z',
}));
const BUSY_CLAIMS = [27, 28, 68, 102, 103, 104, 120, 130].map((n): Issue => ({
  projectId: 'kitchen/busy',
  n,
  title: '',
  state: 'open',
  labels: [],
  updatedAt: '2026-10-29T08:00:00Z',
  claimedBy: 'MSI-1793304550',
  claimedAt: '2026-10-29T08:00:00Z',
}));
const BUSY = { traces: BUSY_TRACES, idle: 11, claims: BUSY_CLAIMS };
const BUSY_SUBJECT = 'Filing finds images named by bare hash, and the panel sees its filing run';

// #141: everything the meta line can hold at once, as on WINDOWSILL: a long branch, CI, a
// PR waiting for review and sources forty minutes behind.
const CROWD_STALE = { kind: 'stale', ageMs: 40 * 60_000, source: 'github' } as const;

const SKILLS = ['next-issue', 'code-review', 'simplify', 'security-review', 'standup'];

export function Kitchen() {
  const [reduce, setReduce] = useState(false);
  const [pressed, setPressed] = useState('nothing yet');
  const [skill, setSkill] = useState('next-issue');
  const press = (what: string) => () => setPressed(what);

  return (
    <div className="kitchen" data-motion={reduce ? 'reduce' : undefined}>
      <header className="kitchen-head">
        <div>
          <h1 className="kitchen-title">Kitchen</h1>
          <p className="label">// every pane, every size, every depth · the parts of Glass</p>
        </div>
        <span className="kitchen-spacer" />
        <p className="kitchen-pressed" aria-live="polite">
          <span className="label">last pressed</span> {pressed}
        </p>
        <Chip tone="signal" pressed={reduce} onClick={() => setReduce((r) => !r)}>
          Reduced motion
        </Chip>
      </header>

      <section className="kitchen-section" aria-labelledby="k-air">
        <h2 id="k-air" className="kitchen-h2">
          In the air
        </h2>
        <div className="kitchen-air">
          <div className="kitchen-stage">
            <div className="floor" aria-hidden="true" />
            <svg
              className="kitchen-links"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <line x1="30" y1="45" x2="20" y2="64" />
              <line x1="80" y1="24" x2="90" y2="10" />
              <line x1="74" y1="78" x2="52" y2="90" />
            </svg>

            <Pane
              onClick={press('The Capitol')}
              title="The Capitol"
              meta="master · ci ✓ · 8h"
              count={69}
              size="xl"
              tilt={7}
              style={{ left: '21%', top: '9%' }}
              footer={
                <>
                  <Sparkline values={WEEKS.capitol} />
                  <span className="ink-attention">◆ 13 need you</span>
                  <span>362 notes</span>
                </>
              }
            >
              <Trace issue="#467" live>
                station packing · live
              </Trace>
              <Trace issue="#563" live>
                claimed
              </Trace>
              <Trace issue="#410" live={false}>
                claimed · idle 19m
              </Trace>
            </Pane>
            <Pane
              onClick={press('Soba')}
              title="Soba"
              count={38}
              size="l"
              tilt={-12}
              style={{ left: '64%', top: '4%' }}
              footer={
                <>
                  <Sparkline values={WEEKS.soba} />
                  <span>148 notes</span>
                </>
              }
            >
              <Trace issue="2" live={false}>
                claimed
              </Trace>
              <span>presentation scripts size the window</span>
            </Pane>
            <Pane
              onClick={press('Flint')}
              title="Flint"
              count={21}
              size="m"
              depth={3}
              tilt={16}
              style={{ left: '4%', top: '57%' }}
              footer={<span>quiet 10 days · 114 notes</span>}
            >
              <span>FlintBench M1+M2 · unmerged branch</span>
            </Pane>
            <Pane
              onClick={press('Terrarium')}
              title="Terrarium"
              count={18}
              size="m"
              depth={2}
              tilt={-9}
              style={{ left: '58%', top: '58%' }}
              footer={<span>8 days · 80 notes</span>}
            >
              <span>depth: creatures pass behind the scenery</span>
            </Pane>
            <Pane
              onClick={press('Windowsill')}
              title="Windowsill"
              count={10}
              size="s"
              depth={2}
              tilt={-16}
              style={{ left: '80%', top: '54%' }}
              footer={<span>9 days · 29 notes</span>}
            />
            <Pane
              onClick={press('Seoul')}
              title="Seoul"
              meta="13 days"
              size="xs"
              depth={3}
              style={{ left: '87%', top: '39%' }}
            />
            <Pane
              onClick={press('Emily')}
              title="Emily"
              meta="12 days"
              size="xs"
              depth={3}
              style={{ left: '3%', top: '8%' }}
            />
            <Pane
              onClick={press('chaps.dev')}
              title="chaps.dev"
              meta="1 open · 7 days"
              size="xs"
              depth={2}
              style={{ left: '40%', top: '84%' }}
            />

            <p className="kitchen-legend">
              <span>pane size · open work</span>
              <span>depth · time since last touch</span>
              <span className="ink-live">— agent trace</span>
              <span>··· shared code</span>
            </p>
          </div>

          <aside className="kitchen-aside">
            <Pane title="Stream">
              <ol className="kitchen-stream">
                <li>
                  <span>now</span>
                  <span>
                    <b className="ink-live">working</b> · #467 station packing isn't monotone
                  </span>
                </li>
                <li>
                  <span>new</span>
                  <span>
                    <b className="ink-signal">claim</b> · #563 two corners still aren't monotone
                  </span>
                </li>
                <li>
                  <span>17m</span>
                  <span>
                    <b>idle</b> · #410 a town with no merchant never trades
                  </span>
                </li>
                <li>
                  <span>today</span>
                  <span>
                    <b className="ink-ice">vault</b> · the grid welded to the arterials (#436)
                  </span>
                </li>
                <li>
                  <span>5h</span>
                  <span>
                    <b className="ink-live">ci passed</b> · TheCapitol
                  </span>
                </li>
              </ol>
            </Pane>
            <Pane title="Needs you · 13" tone="attention">
              <span className="kitchen-decision">
                #557 grass caps the faucet: at 200 citizens the town mints 12 Strands a
                citizen-hour, not 75
              </span>
              <span>
                <Button variant="attention" onClick={press('Decide…')}>
                  Decide…
                </Button>
              </span>
            </Pane>
          </aside>
        </div>
      </section>

      <section className="kitchen-section" aria-labelledby="k-sizes">
        <h2 id="k-sizes" className="kitchen-h2">
          Size <span className="label">area · open issues, square-root scale</span>
        </h2>
        <div className="kitchen-row">
          {PANE_SIZES.map((size) => {
            const s = SIZE_SAMPLES[size];
            return (
              <figure key={size} className="kitchen-figure">
                <Pane
                  onClick={press(s.title)}
                  title={s.title}
                  meta={s.meta}
                  count={size === 'xs' ? undefined : s.count}
                  size={size}
                  footer={size === 'xs' ? undefined : <Sparkline values={WEEKS.steady} />}
                />
                <figcaption className="label">{size}</figcaption>
              </figure>
            );
          })}
        </div>
      </section>

      <section className="kitchen-section" aria-labelledby="k-busy">
        <h2 id="k-busy" className="kitchen-h2">
          Busy{' '}
          <span className="label">
            3 working · 11 idle · 8 claims — each size keeps what fits and counts the rest
          </span>
        </h2>
        <div className="kitchen-row">
          {PANE_SIZES.map((size) => (
            <figure key={size} className="kitchen-figure" data-busy={size}>
              <Pane
                onClick={press(`Busy ${size}`)}
                title="Signal"
                meta={
                  <span className="field-meta">
                    {size !== 'xs' && size !== 's' && <span className="field-branch">main</span>}
                    {size !== 'xs' && <span data-tone="live">ci ✓</span>}
                    <span>2h</span>
                  </span>
                }
                count={size === 'xs' ? undefined : 5}
                size={size}
                className="field-pane"
                footer={size === 'xs' ? undefined : <Sparkline values={WEEKS.steady} />}
              >
                {size === 'xs' ? undefined : (
                  <TracesView
                    fit={fitActivity(BUSY, size)}
                    claims={BUSY_CLAIMS}
                    subject={BUSY_SUBJECT}
                  />
                )}
              </Pane>
              <figcaption className="label">{size}</figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="kitchen-section" aria-labelledby="k-crowd">
        <h2 id="k-crowd" className="kitchen-h2">
          Crowded meta{' '}
          <span className="label">
            branch · ci · age · ⤴ review · stale — the line gives way, never under the count
          </span>
        </h2>
        <div className="kitchen-row">
          {PANE_SIZES.map((size) => (
            <figure key={size} className="kitchen-figure" data-crowd={size}>
              <Pane
                onClick={press(`Crowded ${size}`)}
                title="Windowsill"
                meta={
                  <ProjectMeta
                    branch={size === 'xs' || size === 's' ? null : 'issue-141-meta-line'}
                    ci={size === 'xs' ? null : { text: 'ci ✓', tone: 'live' }}
                    when="10 days"
                    review={1}
                    view={CROWD_STALE}
                    size={size}
                    open={size === 'xs' ? undefined : 10}
                  />
                }
                count={size === 'xs' ? undefined : 10}
                size={size}
                className="field-pane"
                footer={size === 'xs' ? undefined : <Sparkline values={WEEKS.steady} />}
              />
              <figcaption className="label">{size}</figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="kitchen-section" aria-labelledby="k-depth">
        <h2 id="k-depth" className="kitchen-h2">
          Depth <span className="label">translateZ · frame opacity · blur — ink stays crisp</span>
        </h2>
        <div className="kitchen-row kitchen-depths">
          {PANE_DEPTHS.map((depth) => (
            <figure key={depth} className="kitchen-figure">
              <Pane
                href="#k-depth"
                title="Terrarium"
                meta={DEPTH_AGE[depth]}
                count={18}
                size="m"
                depth={depth}
                footer={<Sparkline values={depth < 2 ? WEEKS.steady : WEEKS.quiet} />}
              />
              <figcaption className="label">depth {depth}</figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="kitchen-section" aria-labelledby="k-parts">
        <h2 id="k-parts" className="kitchen-h2">
          Parts
        </h2>
        <div className="kitchen-parts">
          <Pane title="Sparkline" meta="commits per week, 8 weeks">
            <span className="kitchen-sparks">
              <Sparkline values={WEEKS.capitol} />
              <Sparkline values={WEEKS.soba} />
              <Sparkline values={WEEKS.steady} />
              <Sparkline values={WEEKS.quiet} />
            </span>
          </Pane>

          <Pane title="Chips" meta="state carries a glyph, not only a hue">
            <span className="kitchen-wrap">
              <Chip tone="live">2 sessions working</Chip>
              <Chip tone="signal">3 claims held</Chip>
              <Chip tone="attention">13 need you</Chip>
              <Chip>362 notes</Chip>
            </span>
            <span className="kitchen-wrap">
              {SKILLS.map((name) => (
                <Chip key={name} pressed={skill === name} onClick={() => setSkill(name)}>
                  {name}
                </Chip>
              ))}
              <Chip tone="attention" onClick={press('sweep')}>
                sweep 29 worktrees
              </Chip>
            </span>
          </Pane>

          <Pane title="Buttons" meta="… = a further step follows the click">
            <span className="kitchen-wrap">
              <Button onClick={press('Run')}>Run</Button>
              <Button onClick={press('Send an agent…')}>Send an agent…</Button>
              <Button variant="attention" onClick={press('Decide…')}>
                Decide…
              </Button>
              <Button variant="ghost" onClick={press('Open in editor')}>
                Open in editor
              </Button>
              <Button disabled>Launch 0 sessions</Button>
            </span>
          </Pane>

          <Pane title="Traces" meta="2.4 s a crossing · held still under reduced motion">
            <Trace issue="#467" live>
              working · station packing
            </Trace>
            <Trace issue="#563" live>
              working · two corners
            </Trace>
            <Trace issue="#410" live={false}>
              idle 19m
            </Trace>
          </Pane>
        </div>
      </section>
    </div>
  );
}
