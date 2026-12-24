import { fileURLToPath, pathToFileURL } from 'node:url';
import * as template from '@signal/shared';
import type { RequestFiling, RequestProposal } from '@signal/shared';
import type { RunResult } from '../run.js';

/** One issue in file.mjs's record. `id` is GitHub's, which the relation APIs take. */
export interface FiledRef {
  n: number;
  id: number;
  url: string;
  title: string;
}

/** file.mjs's record of a filing so far (`freshRecord()`), kept in `requests.filed`. */
export interface FilingRecord {
  startedAt: string;
  labels: string[] | null;
  assets: { commit: string; paths: Record<string, string> } | null;
  epic: FiledRef | null;
  tickets: Record<string, FiledRef>;
  settled: string[];
  subIssues: string[];
  blockedBy: string[];
  warnings: string[];
}

/** An issue as filing makes it, for the bus. */
export interface FiledIssueEvent extends FiledRef {
  key: string;
  labels: string[];
  createdAt: string | null;
}

export interface FileDeps {
  template: typeof template;
  gh: (args: string[], options?: { input?: string }) => Promise<RunResult>;
  record: FilingRecord;
  save: (record: FilingRecord) => void | Promise<void>;
  imagePath: (id: string) => string | null;
  onIssue?: (issue: FiledIssueEvent) => void;
  /** What finished work leaves behind here, for each ticket's last Done when. */
  trail?: template.Trail;
  pause?: number;
  log?: (line: string) => void;
}

/** What skills/request-work/scripts/file.mjs exports, typed for signald. */
export interface Filer {
  fileProposal(proposal: RequestProposal, hash: string, deps: FileDeps): Promise<RequestFiling>;
  proposalHash(proposal: RequestProposal, t: typeof template): string;
  freshRecord(now?: Date): FilingRecord;
}

/** The repo's own file.mjs: the copy that matches this signald, not whatever a machine synced. */
export const FILER_PATH = fileURLToPath(
  new URL('../../../../skills/request-work/scripts/file.mjs', import.meta.url),
);

export const loadFiler = async (path = FILER_PATH): Promise<Filer> =>
  (await import(pathToFileURL(path).href)) as Filer;

export { template };
