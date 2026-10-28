import { useMemo, type ReactNode } from 'react';
import { Link, type To } from 'react-router';
import { ISSUE_PARAM } from '../route';
import { parseMarkdown, type Block, type Inline, type WikiLink } from './parse';
import './markdown.css';

export interface MarkdownProps {
  source: string;
  /**
   * Draws an Obsidian `[[wiki link]]` (the Vault preview, #20). Without it a wiki link is shown
   * as written, which is what GitHub does with one in an issue.
   */
  wiki?: (link: WikiLink, key: number) => ReactNode;
  /** Where a `#N` goes; by default `?issue=N`, which refocuses the overlay on that issue. */
  issueTo?: (n: number) => To;
}

/**
 * Markdown, drawn from `parseMarkdown`'s tree with React elements only: no
 * `dangerouslySetInnerHTML`, so the text can never become markup. Issue focus (#17) draws issue
 * bodies with it, the Vault tab (#20) notes. `#N` links refocus the overlay on that issue of the
 * same project, keeping the tab underneath.
 */
export function Markdown({ source, wiki, issueTo }: MarkdownProps) {
  const tree = useMemo(() => parseMarkdown(source), [source]);
  const { block } = renderers({ wiki, issueTo });
  return <div className="md">{tree.map(block)}</div>;
}

const defaultIssueTo = (n: number): To => ({ search: `?${ISSUE_PARAM}=${n}` });

function renderers({ wiki, issueTo = defaultIssueTo }: Omit<MarkdownProps, 'source'>) {
  function block(b: Block, key: number): ReactNode {
    switch (b.t) {
      case 'heading': {
        const H = `h${Math.min(b.level + 2, 6)}` as 'h3' | 'h4' | 'h5' | 'h6';
        return (
          <H key={key} className="md-heading" data-level={b.level}>
            {b.c.map(inline)}
          </H>
        );
      }
      case 'para':
        return <p key={key}>{b.c.map(inline)}</p>;
      case 'code':
        return (
          <pre key={key} className="md-pre" data-lang={b.lang || undefined}>
            <code>{b.v}</code>
          </pre>
        );
      case 'quote':
        return <blockquote key={key}>{b.c.map(block)}</blockquote>;
      case 'rule':
        return <hr key={key} />;
      case 'list': {
        const items = b.items.map((item, i) => (
          <li key={i} data-task={item.task === null ? undefined : item.task ? 'done' : 'open'}>
            {item.task !== null && (
              <span className="md-box" role="img" aria-label={item.task ? 'done' : 'not done'}>
                {item.task ? '■' : '□'}
              </span>
            )}
            {item.c.map(block)}
          </li>
        ));
        return b.ordered ? (
          <ol key={key} start={b.start === 1 ? undefined : b.start}>
            {items}
          </ol>
        ) : (
          <ul key={key}>{items}</ul>
        );
      }
      case 'table':
        return (
          <div key={key} className="md-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((c, i) => (
                    <th key={i} scope="col" style={{ textAlign: b.align[i] ?? undefined }}>
                      {c.map(inline)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((c, i) => (
                      <td key={i} style={{ textAlign: b.align[i] ?? undefined }}>
                        {c.map(inline)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  }

  function inline(n: Inline, key: number): ReactNode {
    switch (n.t) {
      case 'text':
        return n.v;
      case 'br':
        return <br key={key} />;
      case 'code':
        return <code key={key}>{n.v}</code>;
      case 'strong':
        return <strong key={key}>{n.c.map(inline)}</strong>;
      case 'em':
        return <em key={key}>{n.c.map(inline)}</em>;
      case 'del':
        return <del key={key}>{n.c.map(inline)}</del>;
      case 'link':
        return (
          <a key={key} href={n.href} target="_blank" rel="noreferrer noopener">
            {n.c.map(inline)}
          </a>
        );
      case 'issue':
        return (
          <Link key={key} className="md-issue" to={issueTo(n.n)} replace>
            #{n.n}
          </Link>
        );
      case 'wiki':
        return wiki ? wiki(n, key) : n.raw;
    }
  }

  return { block };
}
