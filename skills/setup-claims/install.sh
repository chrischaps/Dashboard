#!/usr/bin/env bash
# Puts the claim-before-work rule into a repo, or brings an earlier install up
# to date. Safe to run again: it replaces what it put there and nothing else.
#
#   install.sh <repo-dir> [--base B] [--land push|pr] [--verify "CMD"]
#                         [--accept-issue-branch] [--claim-hint "CMD <n>"] [--no-claude-md]
#
# It writes, inside <repo-dir>:
#   scripts/issue.sh, issue-guard.sh, issue-session.sh, issue-test.sh   the tool, vendored
#   .github/workflows/release-claim.yml   ends a claim when its issue closes (a merge)
#   scripts/issue.conf      this repo's settings (kept if it exists and no option is given)
#   .claude/settings.json   the SessionStart and PreToolUse hooks, merged into what's there
#   CLAUDE.md               the "Claiming issues" section, between claims:begin/end markers
#                           (--no-claude-md: the repo documents claiming itself)
#   .claude/skills/next-issue/SKILL.md   only when the repo has no next-issue skill
#   .claude/skills/close-epic/SKILL.md   only when the repo has no close-epic skill
#   .gitattributes          scripts/issue*.sh stay LF on Windows checkouts
# It commits nothing.

set -euo pipefail

KIT=$(cd "$(dirname "$0")/kit" && pwd)
die() { echo "install.sh: $*" >&2; exit 1; }

repo=${1:?usage: install.sh <repo-dir> [options]}
shift
opt_base="" opt_land="" opt_verify="" opt_accept="" opt_hint="" given="" claude_md=1
while [ $# -gt 0 ]; do
  case $1 in
    --base) opt_base=${2:?}; given=1; shift ;;
    --land) opt_land=${2:?}; given=1; shift
            [ "$opt_land" = push ] || [ "$opt_land" = pr ] || die "--land is push or pr" ;;
    --verify) opt_verify=${2:?}; given=1; shift ;;
    --accept-issue-branch) opt_accept=1; given=1 ;;
    --claim-hint) opt_hint=${2:?}; given=1; shift ;;
    --no-claude-md) claude_md="" ;;
    *) die "unknown option $1" ;;
  esac
  shift
done

cd "$repo"
top=$(git rev-parse --show-toplevel) || die "$repo isn't a git repo"
cd "$top"
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
name=$(basename "$main")

mkdir -p scripts .claude .github/workflows
for f in issue.sh issue-guard.sh issue-session.sh issue-test.sh; do
  cp "$KIT/scripts/$f" "scripts/$f"
  chmod +x "scripts/$f"
done
cp "$KIT/workflows/release-claim.yml" .github/workflows/release-claim.yml

# --- scripts/issue.conf
if [ ! -f scripts/issue.conf ] || [ -n "$given" ]; then
  if [ -z "$opt_base" ]; then
    opt_base=$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##' || true)
    [ -n "$opt_base" ] || opt_base=$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name 2>/dev/null || echo main)
  fi
  {
    echo "# Settings for scripts/issue.sh (see its header). Written by setup-claims; edit freely."
    echo "base=$opt_base"
    echo "land=${opt_land:-pr}"
    [ -z "$opt_verify" ] || printf 'verify=%q\n' "$opt_verify"
    [ -z "$opt_accept" ] || echo "accept_issue_branch=1"
    [ -z "$opt_hint" ] || printf 'claim_hint=%q\n' "$opt_hint"
  } >scripts/issue.conf
fi
# shellcheck disable=SC1091
base="" land="" verify="" accept_issue_branch="" claim_hint=""
. scripts/issue.conf

# --- .claude/settings.json: drop our old entries, add the current ones
js=$(cat <<'EOF'
const fs = require('fs');
const path = '.claude/settings.json';
const s = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')) : {};
const ours = (h) => /scripts\/issue-(guard|session)\.sh/.test(h.command || '');
const prune = (groups) => (groups || [])
  .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !ours(h)) }))
  .filter((g) => g.hooks.length > 0);
const cmd = (f) => `bash "$CLAUDE_PROJECT_DIR/scripts/${f}"`;
s.hooks = s.hooks || {};
s.hooks.SessionStart = [
  ...prune(s.hooks.SessionStart),
  { hooks: [{ type: 'command', command: cmd('issue-session.sh'), timeout: 30 }] },
];
s.hooks.PreToolUse = [
  ...prune(s.hooks.PreToolUse),
  {
    matcher: 'Bash',
    hooks: [
      { type: 'command', if: 'Bash(git commit *)', command: cmd('issue-guard.sh'), timeout: 60 },
      { type: 'command', if: 'Bash(git push *)', command: cmd('issue-guard.sh'), timeout: 60 },
    ],
  },
];
fs.writeFileSync(path, JSON.stringify(s, null, 2) + '\n');
EOF
)
node -e "$js" || die "couldn't update .claude/settings.json (needs node)"

# --- CLAUDE.md section
if [ "$land" = push ]; then
  land_text="verify, catch up with $base, fast-forward push to it, release the claim"
else
  land_text="verify, push the branch and open a PR to $base; the merge closes the issue and that releases the claim"
fi
extra=""
if [ "$accept_issue_branch" = 1 ]; then
  extra="**Both claim forms count here.** An \`issue-<n>\` branch on origin, made by \`${claim_hint:-the older claim tool}\`, holds its issue too (with no TTL), and the hook lets the session working on that branch through. \`scripts/issue.sh list\` shows both kinds."
fi
section=$(sed -e "s|{{REPO}}|$name|g" -e "s|{{LAND_TEXT}}|$land_text|" "$KIT/claude-md.md")
if [ -n "$extra" ]; then section=${section/\{\{EXTRA\}\}/$extra}; else section=$(grep -vxF -- '- {{EXTRA}}' <<<"$section"); fi
[ -z "$claude_md" ] || { touch CLAUDE.md; SECTION=$section node -e '
const fs = require("fs");
const md = fs.readFileSync("CLAUDE.md", "utf8").replace(/\r\n/g, "\n");
const sec = process.env.SECTION.trim() + "\n";
const re = /<!-- claims:begin[\s\S]*?<!-- claims:end -->\n?/;
const out = re.test(md) ? md.replace(re, () => sec) : md.replace(/\n*$/, md.trim() ? "\n\n" : "") + sec;
fs.writeFileSync("CLAUDE.md", out);
'; }

# --- the next-issue and close-epic skills, unless the repo has its own
added="" kept=""
for s in next-issue close-epic; do
  if [ ! -e ".claude/skills/$s" ]; then
    mkdir -p ".claude/skills/$s"
    cp "$KIT/skills/$s/SKILL.md" ".claude/skills/$s/SKILL.md"
    added="$added $s"
  else
    kept="$kept $s"
  fi
done
skill=${added:+added .claude/skills:$added}
[ -z "$kept" ] || skill="${skill:+$skill; }kept the repo's own:$kept"

# --- a repo that ignores .claude/ wholesale still has to ship the hooks and the skills.
# Each shipped file is checked on its own: an earlier install may have un-ignored settings.json
# and next-issue but not a skill the kit gained since (close-epic, in Flint).
shipped=(.claude/settings.json .claude/skills/next-issue/SKILL.md .claude/skills/close-epic/SKILL.md)
hidden() { local f; for f in "${shipped[@]}"; do [ -e "$f" ] && git check-ignore -q "$f" && echo "$f"; done; return 0; }
if [ -n "$(hidden)" ]; then
  sed -i -E 's#^(/?\.claude)/?$#\1/*#' .gitignore
  for keep in '!.claude/settings.json' '!.claude/skills/' '.claude/skills/*' '!.claude/skills/next-issue/' '!.claude/skills/close-epic/'; do
    grep -qxF "$keep" .gitignore || printf '%s\n' "$keep" >>.gitignore
  done
  still=$(hidden)
  [ -z "$still" ] || die ".gitignore still hides $(echo $still); un-ignore it by hand"
fi

# --- line endings
grep -qxF 'scripts/issue*.sh text eol=lf' .gitattributes 2>/dev/null \
  || printf '%s\n' 'scripts/issue*.sh text eol=lf' >>.gitattributes

echo "claims installed in $top (base $base, land $land${verify:+, verify: $verify}${accept_issue_branch:+, issue-<n> branches count too}); $skill"
echo "review with: git -C \"$top\" status; then commit on a branch and open a PR"
