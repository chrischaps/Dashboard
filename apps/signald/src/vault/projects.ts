import type { Project } from '@signal/shared';

/**
 * Which project a note belongs to (DESIGN.md §6): the one whose title prefix it starts with.
 *
 * A project's prefixes are its `aliases`, which the registry fills from `vaultPrefixes` in
 * `signal.config.json` ("The Capitol", "Capitol "), or from its display name when the config
 * gives none. Configured prefixes match as written, so "Flint" also claims "FlintKart Ghosts".
 * The display name is a guess, so it also has to end at a word boundary, and it is tried
 * even when prefixes are configured: "Signal" catches "Signal: the Field" as well as the
 * configured "Signal ". Hidden projects keep their configured prefixes but get no guess. The
 * longest prefix wins, so "FlintKart" beats "Flint".
 */
export interface Prefix {
  projectId: string;
  prefix: string;
  /** The display name, which must end at a word boundary. */
  guessed: boolean;
}

export function prefixesOf(projects: Iterable<Project>): Prefix[] {
  const out: Prefix[] = [];
  for (const p of projects) {
    const name = p.name.trim();
    // The registry falls back to `[name]` when nothing is configured; that's still a guess.
    const fallback = p.aliases.length === 1 && p.aliases[0]!.trim() === name;
    const configured = fallback ? [] : p.aliases.filter((a) => a.trim() !== '');
    for (const prefix of configured) out.push({ projectId: p.id, prefix, guessed: false });
    const covered = configured.some((a) => a.toLowerCase() === name.toLowerCase());
    if (name.length >= 3 && !covered && !p.hidden)
      out.push({ projectId: p.id, prefix: name, guessed: true });
  }
  // Longest first, so the first match is the most specific one.
  return out.sort((a, b) => b.prefix.length - a.prefix.length);
}

export function projectOf(title: string, prefixes: readonly Prefix[]): string | null {
  const lower = title.toLowerCase();
  for (const { projectId, prefix, guessed } of prefixes) {
    if (!lower.startsWith(prefix.toLowerCase())) continue;
    if (guessed && /[\p{L}\p{N}]/u.test(title.charAt(prefix.length))) continue;
    return projectId;
  }
  return null;
}

/** A key that changes whenever the prefixes would, so the collector knows when to re-assign. */
export function prefixKey(prefixes: readonly Prefix[]): string {
  return prefixes.map((p) => `${p.projectId}\u0000${p.prefix}\u0000${+p.guessed}`).join('\n');
}
