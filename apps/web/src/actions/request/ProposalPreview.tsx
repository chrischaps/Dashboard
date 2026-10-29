import { asRequestProposal, type Run, type Skill } from '@signal/shared';
import { JsonPanel } from '../JsonPanel';

/**
 * The proposal as it came back, read-only: how the agent read the request, the body of work,
 * and a card per ticket. It stands in for the proposal panel (#108), which reviews, edits and
 * files; the pane becomes that panel when it lands.
 */
export function ProposalPreview({ run, skill }: { run: Run; skill: Skill | null }) {
  const proposal = asRequestProposal(run.result);
  if (!proposal) return <JsonPanel run={run} skill={skill} result={run.result} />;
  const work = proposal.bodyOfWork;
  return (
    <div className="req-proposal">
      <p className="req-summary">
        <span className="req-chip" data-kind={proposal.kind}>
          {proposal.kind}
        </span>
        {proposal.summary}
      </p>
      {work !== 'none' && (
        <p className="label req-work">
          {'existing' in work ? `joins ${work.existing}` : `a new epic · ${work.new.title}`}
        </p>
      )}
      <ol className="req-tickets">
        {proposal.tickets.map((t) => (
          <li key={t.key} className="req-ticket" data-dup={t.duplicateOf ? true : undefined}>
            <div className="req-ticket-head">
              <span className="req-ticket-key">{t.key}</span>
              <b className="req-ticket-title">{t.title}</b>
            </div>
            <p className="req-ticket-why">{t.why}</p>
            <p className="label req-ticket-facts">
              {[
                t.kind,
                `impact ${t.impact.level}`,
                `complexity ${t.complexity.level}`,
                t.dependsOn.length > 0 && `after ${t.dependsOn.join(', ')}`,
                t.risks.length > 0 &&
                  `${t.risks.length} ${t.risks.length === 1 ? 'risk' : 'risks'}`,
                t.duplicateOf && `may duplicate ${t.duplicateOf}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </li>
        ))}
      </ol>
      <p className="act-soon req-soon">
        Nothing is filed. Reviewing, editing and filing these arrive with the proposal panel (#108).
      </p>
    </div>
  );
}
