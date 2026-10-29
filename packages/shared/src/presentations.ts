// Presentations (#77): the page an agent makes to show its change (Chris's CLAUDE.md) and links
// from its PR's body, e.g. "**Presentation:** https://claude.ai/artifact/CtDSx4JekRMDfbzxm7xGud".

/** A claude.ai Artifact link, in either of its two forms. */
const ARTIFACT = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+/g;

/**
 * The presentation a markdown body links to: the first Artifact link on a line that says
 * "presentation", else the first Artifact link at all. Null when there's none.
 */
export function presentationIn(markdown: string | null | undefined): string | null {
  if (!markdown) return null;
  let first: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const links = line.match(ARTIFACT);
    if (!links) continue;
    if (/presentation/i.test(line)) return links[0]!;
    first ??= links[0]!;
  }
  return first;
}
