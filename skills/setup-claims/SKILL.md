---
name: setup-claims
description: Set up (or update) the claim-before-work rule in a GitHub repo, so agents on any machine claim an issue before working on it. Use when asked to "set up claims", "add claiming to this project", "install the claim hook", "update the claim tool", or when starting a new project that agents will work on. Vendors scripts/issue.sh and its hooks into the repo, adds the CLAUDE.md section and the next-issue and close-epic skills, tests the hook, and opens a PR.
dashboard:
  label: Set up claims
  scope: project
  icon: lock
  inputs:
    - name: land
      label: How work lands
      type: choice
      options: [pr, push]
      default: pr
      required: true
    - name: verify
      label: Verify command (optional)
      type: string
      required: false
  result: session
---

# Set up claims

Chris runs Claude agents on several machines (the desktop MSI, the laptop LEGION, `--bg` sessions), all as one GitHub user. So every issue is claimed before anyone works on it, the same way in every repo: a claim is the branch `claim/issue-<n>` on origin, made, renewed, stolen and landed by `scripts/issue.sh`. A hook in the repo's committed `.claude/settings.json` refuses `git commit` / `git push` of issue work the session hasn't claimed, so the rule reaches every machine with a `git pull` and no per-machine setup.

This skill's folder holds the canonical copy (`kit/`) and `install.sh`, which vendors it into a repo. The canonical home is `skills/setup-claims` in chrischaps/Dashboard. Change the tool there, run its tests, then re-run this skill in each repo to update it.

## Steps

1. **Find the repo and its habits.** Work in the project's repo (the session's folder). Read its `CLAUDE.md` and recent history to learn:
   - the base branch (`gh repo view --json defaultBranchRef`);
   - how work lands: `pr` (branch + PR, Chris merges; the default) or `push` (fast-forward straight to the base, like The Capitol). Use the `land` input if given;
   - a quick smoke check worth running before each land, if any (`verify` input, or the repo's CI script). Keep it fast: it runs again on every catch-up.
   - whether it already claims another way (an `issue-<n>` branch, a `claimed` label, a script under `tools/`). If so, ask Chris whether to migrate or accept both; `--accept-issue-branch --claim-hint "<old command> <n>"` keeps the old form valid.
2. **Make a branch** for the change (in a worktree if the session has one), never on the base branch directly.
3. **Install:**
   ```bash
   bash "<this folder>/install.sh" <repo-dir> --land pr [--verify "<cmd>"] [--base <branch>]
   ```
   It's idempotent: re-running updates the vendored scripts, the hooks and the CLAUDE.md section, and keeps everything else.
4. **Test it in the repo:** `bash scripts/issue-test.sh` must print `all passed`. Then check the guard on a real hook payload:
   ```bash
   printf '{"cwd":"%s","tool_input":{"command":"git commit -m \\"Closes #999999\\""}}' "$(pwd)" | bash scripts/issue-guard.sh; echo "exit $?"
   ```
   It must exit 2 with a reason that says how to claim.
5. **Read the diff** (`git diff`, `git status`): the CLAUDE.md section reads well in context, `.claude/settings.json` kept the repo's own settings.
6. **Commit and open a PR** titled "Claim issues before working on them", explaining the rule and what the hook refuses. Don't merge it: Chris does.
7. Say in the final message that once merged, every machine picks the rule up on its next `git pull`, and that cloud project threads don't run repo hooks. The install also adds `.github/workflows/release-claim.yml`, which ends each claim when its issue closes (the merge), so the repo needs GitHub Actions on; its header has the manual check.
