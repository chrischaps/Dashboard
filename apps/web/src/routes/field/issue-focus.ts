import type { Decision } from './needs';

/**
 * Where Decide goes. #17 (Issue focus) replaces this with its own view of the issue: the
 * options, the comment box and the claim. Until then it opens the issue on GitHub.
 */
export function openIssueFocus(decision: Decision): void {
  if (decision.href) window.open(decision.href, '_blank', 'noopener,noreferrer');
}
