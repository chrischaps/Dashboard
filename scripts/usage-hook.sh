#!/usr/bin/env bash
# Claude usage for Signal (#88). Claude Code hands its status line command a JSON input whose
# `rate_limits` block holds the session (5-hour) and weekly usage. This keeps the latest one
# where signald's usage collector reads it: $SIGNAL_USAGE_DIR/<host>.json, ~/.signal/usage by
# default. Point every machine at one synced folder to see the newest reading from any of them.
#
# The easy way is "wire the status line" on the Field's empty usage meter (#158). signald keeps
# a copy of this script at ~/.signal/usage-hook.sh and wraps your status line command whole:
#   bash ~/.signal/usage-hook.sh bash -c '<your command, each ' in it written as '\''>'
# It saves the input, then runs the rest of the line with the same input on stdin and exits
# with its status, so the line prints (or blanks on a failure) exactly as it did before.
#
# Or by hand, inside your own status line script, before it prints:
#   printf '%s' "$input" | bash ~/.signal/usage-hook.sh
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
  # The line's own status: Claude Code blanks a status line whose command fails (#157, try 10).
  printf '%s' "$input" | "$@"
  exit $?
fi
exit 0
