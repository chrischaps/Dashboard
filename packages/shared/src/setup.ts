// Setting Signal up on a machine: where the repos are, what's installed, and the folders finished
// work is saved in. Changed only on the machine itself, like its devices: these are its folders.

export const SETUP_PATH = '/api/setup';
export const SETUP_TOOLS_PATH = '/api/setup/tools';

/** A folder Signal scans, or could: `repos` is how many git repos sit directly in it. */
export interface RootFolder {
  /** As the config writes it: `~/code`. */
  path: string;
  exists: boolean;
  repos: number;
}

/** A folder finished work is saved in, or null when this person keeps none. */
export interface KeptFolder {
  path: string;
  exists: boolean;
}

/** `GET /api/setup`, and what `POST` answers once it's saved. */
export interface SetupStatus {
  roots: RootFolder[];
  /** The usual places that hold repos here and aren't scanned yet. */
  suggested: RootFolder[];
  vault: KeptFolder | null;
  presentations: KeptFolder | null;
  /** The file it's all kept in, with `/`. */
  path: string;
  /** What's wrong with a config file, when one can't be used. */
  problems: string[];
}

/** `POST /api/setup`: a field left out stays as it is; null turns a folder off. */
export interface SetupBody {
  roots?: string[];
  vault?: string | null;
  presentations?: string | null;
}

export type SetupField = keyof SetupBody;

/** 400, naming the field to look at; 409 when config.local.json itself can't be used. */
export interface SetupError {
  error: string;
  field?: SetupField;
}

/** A program Signal runs, as it was found. */
export interface SetupTool {
  name: 'git' | 'gh' | 'claude';
  state: 'ok' | 'missing' | 'signed-out';
  /** Its version, or what it said. */
  said: string | null;
}
