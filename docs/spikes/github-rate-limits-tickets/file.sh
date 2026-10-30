#!/usr/bin/env bash
# Files spike #186's two follow-up tickets (docs/spikes/github-rate-limits.md), over REST so a
# spent GraphQL hour can't stop it, and links each to #186 in a comment. Run it once, from
# anywhere in the repo:
#   bash docs/spikes/github-rate-limits-tickets/file.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=chrischaps/Dashboard

file() { # <title> <body file> <label>...
  local title=$1 body=$2 args=() label
  shift 2
  for label in "$@"; do args+=(-f "labels[]=$label"); done
  gh api "repos/$repo/issues" -f title="$title" -F body=@"$body" "${args[@]}" -q '"#\(.number) \(.html_url)"'
}

a=$(file "Signal asks GitHub what changed for free, and polls GraphQL only when something did" \
  "$here/etag-probes.md" enhancement daemon impact:high complexity:medium)
echo "$a"
b=$(file "Agents and skills read GitHub over REST, so a spent GraphQL hour doesn't stop them" \
  "$here/rest-reads.md" enhancement documentation impact:medium complexity:low)
echo "$b"
gh api "repos/$repo/issues/186/comments" \
  -f body="Follow-ups filed from the spike: ${a%% *} (ETag'd probes in front of Signal's poller) and ${b%% *} (agents read over REST)." \
  -q .html_url
