import { inTime, run } from '../run.js';

/**
 * Which Vault files are OneDrive cloud-only, told without opening them (#18).
 *
 * A cloud-only file is a placeholder: reading it makes OneDrive download it, and offline the read
 * fails. Windows marks one with file attributes that Node can't see, so one PowerShell call
 * enumerates the folder and prints each `.md` file's attributes. Enumerating a folder reads its
 * directory entries, never file data, so nothing is downloaded. The folder reaches PowerShell
 * through an environment variable, never inside the script text, so no path is ever parsed as
 * code. Measured on 2026-10-28 over the 852-note Vault: 140–180 ms a call.
 *
 * Everywhere else every file counts as local.
 */
export type AttributeReader = (dir: string) => Promise<Map<string, number> | null>;

/** `attrib` shows it as O. */
export const FILE_ATTRIBUTE_OFFLINE = 0x1000;
/** Opening the file fetches it (some providers use this one). */
export const FILE_ATTRIBUTE_RECALL_ON_OPEN = 0x40000;
/** Reading the file's data fetches it: OneDrive's Files On-Demand placeholders. */
export const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS = 0x400000;

const CLOUD_ONLY =
  FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;

export function isCloudOnly(attributes: number | undefined): boolean {
  return attributes !== undefined && (attributes & CLOUD_ONLY) !== 0;
}

// UTF-8 out, so names with em dashes and accents survive; one `<attributes>\t<path>` per line.
const SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$dir = [IO.DirectoryInfo]::new($env:SIGNAL_VAULT_DIR)',
  'foreach ($f in $dir.EnumerateFiles("*.md", [IO.SearchOption]::AllDirectories)) {',
  '  [Console]::Out.Write([string][int]$f.Attributes + [char]9 + $f.FullName + [char]10)',
  '}',
].join('; ');

/**
 * Every `.md` file under `dir` and its attribute bits, keyed by path with `/` separators.
 * Null when the call failed: the caller must then not read anything it can't vouch for. Throws
 * `TimedOut` when it never came back (#331), which the Vault collector shows.
 */
export const readAttributes: AttributeReader = async (dir) => {
  if (process.platform !== 'win32') return new Map();
  const res = inTime(
    await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { env: { SIGNAL_VAULT_DIR: dir } },
    ),
  );
  if (res.exitCode !== 0) return null;
  const out = new Map<string, number>();
  for (const line of res.stdout.split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    out.set(slashes(line.slice(tab + 1)), Number(line.slice(0, tab)));
  }
  return out;
};

export const slashes = (path: string) => path.replaceAll('\\', '/');
