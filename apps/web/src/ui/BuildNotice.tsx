import { buildNotice, type ServedBuild } from '@signal/shared';
import { useSignal } from '../store/signal';
import './BuildNotice.css';

/**
 * #126: a quiet amber line when Signal is serving a commit that isn't current `origin/main`:
 * off main, or behind it. Nothing at all when it's current. On 2026-10-29 a checkout switched
 * to an old branch served a build without #106-#108, and only raw JSON gave it away.
 *
 * `field` is the Field header's strip; `panel` sits under a raw result, where the skill's own
 * panel may be one of the commits this build lacks.
 */
export function BuildNotice({ where }: { where: Where }) {
  return <BuildNoticeView build={useSignal((s) => s.state.build)} where={where} />;
}

type Where = 'field' | 'panel';

/** The notice for a given build, without the store: what the tests render. */
export function BuildNoticeView({ build, where }: { build: ServedBuild | null; where: Where }) {
  const parts = buildNotice(build);
  if (!build || !parts) return null;
  const detail = [
    `${build.commit.slice(0, 7)} ${build.subject}`,
    `from ${build.root}`,
    build.baseCommit ? `origin/${build.base} is ${build.baseCommit.slice(0, 7)}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <p className="build-notice" data-where={where} role="status" title={detail}>
      <span className="build-notice-mark" aria-hidden="true" />
      {where === 'panel' && <span>This skill's panel may be on {build.base}: Signal is </span>}
      {parts.map((part, i) => (
        <span key={i} className="build-notice-part">
          {where === 'field' && i === 0 ? `Signal is ${part}` : part}
        </span>
      ))}
    </p>
  );
}
