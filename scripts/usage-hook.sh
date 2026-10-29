#!/usr/bin/env bash
# Claude usage for Signal (#88). Claude Code hands its status line command a JSON input whose
# `rate_limits` block holds the session (5-hour) and weekly usage. This keeps the latest one
# where signald's usage collector reads it: $SIGNAL_USAGE_DIR/<host>.json, ~/.signal/usage by
# default. Point every machine at one synced folder to see the newest reading from any of them.
#
# Use it either way:
#   1. Inside your own status line script, before it prints:
#        printf '%s' "$input" | bash ~/dev/Dashboard/scripts/usage-hook.sh
#   2. As a wrapper, in ~/.claude/settings.json ("statusLine": {"type": "command", ...}):
#        bash ~/dev/Dashboard/scripts/usage-hook.sh bash ~/.claude/statusline-command.sh
#      It saves the input, then runs the rest of the line with the same input on stdin.
#
# Needs no jq: it writes the input as it came, and only when it carries rate_limits, so a
# session that hasn't had a reply yet never overwrites a good reading.

input=$(cat)
dir=${SIGNAL_USAGE_DIR:-$HOME/.signal/usage}
case $input in
  *'"rate_limits"'*)
    host=$(hostname 2>/dev/null || echo unknown)
    mkdir -p "$dir" 2>/dev/null &&
      printf '%s' "$input" > "$dir/.$host.json.$$" 2>/dev/null &&
      mv -f "$dir/.$host.json.$$" "$dir/$host.json" 2>/dev/null
    ;;
esac
if [ $# -gt 0 ]; then
  printf '%s' "$input" | "$@"
fi
exit 0
