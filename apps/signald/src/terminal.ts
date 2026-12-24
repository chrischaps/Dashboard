/**
 * Opening a terminal window or a deep link from a daemon that has neither, on each system
 * (#23). Always an argument array: what the user named (a session, a folder) is never parsed by
 * a shell. The one script here, for Linux, is a constant that takes the command as its arguments.
 */
export interface Spawnable {
  file: string;
  args: string[];
}

export interface TerminalAsk {
  title: string;
  /** The program and its arguments. */
  argv: readonly string[];
  cwd?: string;
}

/** What opens a terminal running `argv`. */
export function terminalCommand(
  { title, argv, cwd }: TerminalAsk,
  platform: NodeJS.Platform = process.platform,
): Spawnable {
  if (platform === 'win32')
    return {
      file: 'wt.exe',
      args: ['-w', 'new', 'new-tab', '--title', title, ...(cwd ? ['-d', cwd] : []), ...argv],
    };
  if (platform === 'darwin') {
    // Terminal types this line into a new window's shell, so each word is quoted for it.
    const line = `${cwd ? `cd ${sq(cwd)} && ` : ''}${argv.map(sq).join(' ')}`;
    const script = [
      'on run argv',
      'tell application "Terminal"',
      'activate',
      'do script (item 1 of argv)',
      'end tell',
      'end run',
    ];
    return { file: 'osascript', args: [...script.flatMap((l) => ['-e', l]), line] };
  }
  return { file: 'sh', args: ['-c', LINUX_TERMINAL, 'sh', cwd ?? '.', ...argv] };
}

/** What opens a link in whichever app handles it. The caller checks the url. */
export function openCommand(url: string, platform: NodeJS.Platform = process.platform): Spawnable {
  if (platform === 'win32') return { file: 'cmd.exe', args: ['/d', '/c', 'start', '', url] };
  return { file: platform === 'darwin' ? 'open' : 'xdg-open', args: [url] };
}

// Linux has no one terminal: the distribution's choice first, then the common ones. It runs on
// in the background, because most stay in the foreground until their window closes.
const LINUX_TERMINAL = `cd "$1" || exit 1
shift
for t in x-terminal-emulator gnome-terminal konsole xfce4-terminal alacritty xterm; do
  command -v "$t" >/dev/null 2>&1 || continue
  case "$t" in
    gnome-terminal) set -- "$t" -- "$@" ;;
    xfce4-terminal) set -- "$t" -x "$@" ;;
    *) set -- "$t" -e "$@" ;;
  esac
  nohup "$@" >/dev/null 2>&1 &
  exit 0
done
echo "no terminal program found; run this in one yourself: $*" >&2
exit 1`;

const sq = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;
