# Configuration

Signal works with none of this. The setup screen (`Ctrl K`, **Set up Signal**) writes the three settings most people want; the rest are for when you want them.

There are two files, both optional, both in Signal's home: `~/.signal`, or `$SIGNAL_HOME`.

| File                  | For                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.local.json`   | This machine: where the repos and folders are, its budget, its names. Written on the first run.                                                |
| `signal.config.json`  | Your projects: what they're called, which to hide, which share code. To use one on several machines, keep it in a synced folder and point `$SIGNAL_CONFIG` at it. |

Either file may hold any setting. Where both do, `config.local.json` wins, setting by setting; `projects` is merged project by project. A file with a mistake in it is skipped whole, and the Field names the mistake and where it is.

```json
{
  "roots": ["~/code", "~/work"],
  "vault": "~/Notes",
  "presentations": "~/Documents/Presentations",
  "hidden": ["you/old-experiment"],
  "links": [["you/app", "you/library"]],
  "agentBudget": 5,
  "projects": {
    "you/app": {
      "name": "My App",
      "vaultPrefixes": ["My App", "App "],
      "mergeMethod": "rebase",
      "deleteBranch": true
    }
  }
}
```

## Settings

| Setting         | When unset    | What it does                                                                                                                                                    |
| --------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roots`         | `["~/dev"]`   | Folders whose direct children are your repos. The first run looks in the usual places and starts with those that hold some.                                     |
| `vault`         | `null`        | A folder of markdown notes. A note belongs with an issue when it names it (`#12`) and its title starts with the project's name or one of its `vaultPrefixes`.    |
| `presentations` | `null`        | Where pages that show finished work are saved, one folder per project. The folder must be called `Presentations`: that's how Signal knows a path to one in a comment. |
| `hydrateVault`  | `false`       | Also read notes that are only in OneDrive's cloud, which downloads them. Otherwise they're listed by title.                                                     |
| `hidden`        | `[]`          | Repos left off the Field, by `owner/name` or folder. **◌ hidden**, on the Field, brings one back.                                                              |
| `links`         | `[]`          | Pairs of repos that share code. The Field draws a line between them.                                                                                            |
| `agentBudget`   | `null`        | How many agent sessions may be live here at once. Launches past it wait their turn. Unset, there's no limit.                                                    |
| `githubReserve` | `1500`        | How much of GitHub's 5,000 points an hour Signal leaves for you and your agents. Read at startup.                                                               |
| `keepFree` | `{ "belowGb": 60, "untilGb": 150 }` | On Windows with the Sweep skill installed: when the drive your first root is on has less than `belowGb` free, delete cargo build output that is provably safe to delete, oldest first, until `untilGb` is. `"off"` never does. On a small drive, set both lower. A project with `cleanOnClose` `"off"` keeps its folders. |
| `laptop`        | `null`        | An SSH host to offer as a place to launch.                                                                                                                      |
| `remoteHosts`   | `[]`          | This machine's Tailscale names, which let a paired phone in. See [the README](../README.md#signal-on-your-phone). Read at startup.                              |
| `peers`         | `[]`          | Your other machines, to switch between on a phone. Read at startup.                                                                                             |

### Projects

`projects` is keyed by `owner/name`, or by the repo's folder. Each may set:

| Setting              | When unset      | What it does                                                                                                                                             |
| -------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`               | the repo's name | What to call it.                                                                                                                                         |
| `vaultPrefixes`      | its name        | Note titles that start with one of these belong to it.                                                                                                   |
| `mergeMethod`        | `"squash"`      | How **Approve & merge** merges: `"squash"`, `"merge"` or `"rebase"`.                                                                                     |
| `deleteBranch`       | `false`         | Delete the branch after merging.                                                                                                                         |
| `retireAfterMinutes` | `30`            | Stop a background session once it's been idle this long on a closed issue. `"off"` leaves them.                                                          |
| `cleanOnClose`       | `"worktrees"`   | On Windows with the Sweep skill installed, what to clear when an issue closes: `"worktrees"` that are provably safe to remove, and then their merged branches here and on GitHub; only their build output (`"targets"`), or nothing (`"off"`). `"off"` also keeps the project's build output from `keepFree`. |

## Environment

| Variable         | What it does                                                    |
| ---------------- | --------------------------------------------------------------- |
| `SIGNAL_HOME`    | Signal's home, instead of `~/.signal`.                          |
| `SIGNAL_CONFIG`  | Another path for `signal.config.json`. `--config` does the same. |
| `SIGNAL_PORT`    | The port the desktop shell uses, instead of 4317. signald itself takes `--port`. |
| `SIGNAL_REPO`    | Where the desktop shell finds this checkout.                    |
| `SIGNAL_USAGE_DIR` | A folder for usage readings, to share them between machines.  |
