/**
 * Hiding a project from Signal's UI, and bringing it back (#154). The project stays on disk and
 * in the registry with `hidden: true`, as a hand edit to `hidden` in the config leaves it; every
 * view already leaves hidden projects out. The change is this machine's: it is written to its
 * config.local.json, so the laptop keeps its own list.
 */
export const PROJECT_HIDDEN_PATH = '/api/projects/hidden';

/** `POST /api/projects/hidden` (token required). */
export interface HideProjectBody {
  projectId: string;
  /** true hides it, false brings it back. */
  hidden: boolean;
}

/** What the route answers once the file is written and the project changed. */
export interface HideProjectAnswer {
  projectId: string;
  hidden: boolean;
  /** This machine's `hidden` list as written, shared entries included. */
  list: string[];
  /** The file it was written to: this machine's config.local.json. */
  path: string;
}
