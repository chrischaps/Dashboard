// Spike #186: the 17:00 UTC hour of 2026-10-30, replayed with the GitHub poller's schedule rules
// (collectors/github.ts) against the minutes Signal's event log (~/.signal/signal.db, kinds
// issue.updated, ci.runs and pr.*) recorded a change. Prints the hour's polls and points as
// Signal spends them today, and with the ETag probes (github-rate-limits-tickets/etag-probes.md).
// It makes no GitHub calls.
//   node docs/spikes/github-hour-replay.mjs

/** Minutes past 17:00 with a change, per repo. */
const CHANGES = {
  dashboard: [5, 15, 18, 20, 21, 23, 25, 31, 33, 34, 35, 36, 44, 46],
  flint: [9, 11, 12, 13, 14, 18, 19, 24, 25, 29, 48, 51, 59],
  terrarium: [4, 6, 13, 14, 16, 21, 23, 24, 30, 51, 52, 53, 54, 55, 56, 57],
  easel: [14, 17, 18],
  'chaps-dev': [24, 28],
};
/** The last change in the hour before, in minutes relative to 17:00: these start active. */
const BEFORE = { dashboard: -28, easel: -20, flint: -7, marginalia: -24, terrarium: -13 };
/** The other 27 repos Signal watched, none changed since 16:00. */
const QUIET = [
  'thecapitol', 'soba', 'seoul', 'housingdata', 'love-android', 'bridge', 'character', 'click',
  'cpal', 'docs.chaps.dev', 'egui_node_graph2', 'emily', 'fakinit', 'fishbowl', 'flintkart',
  'float', 'isms', 'lovelibs', 'marbleworks', 'nyout', 'scratcher', 'shaderplayground',
  'stillwater', 'taskman', 'trike', 'chromatic-tuner-android', 'vets',
];
/** REPO_QUERY is 4 points for any repo; repos with open epics pay for epicQuery too. */
const EPIC_POINTS = { dashboard: 2, flint: 1 };

const rows = [...Object.keys(CHANGES), 'marginalia', ...QUIET].map((id, i) => {
  const changed = new Set(CHANGES[id] ?? []);
  let last = BEFORE[id] ?? -999;
  let interval = last > -60 ? 1 : 15;
  // Quiet repos are spread across the 15 minutes, as their first polls after a start are.
  let next = last > -60 ? 0 : (i * 7) % 15;
  const polls = new Set();
  for (let m = 0; m < 60; m++) {
    // A change minute is always a poll: that's where Signal found it.
    if (m !== next && !changed.has(m)) continue;
    polls.add(m);
    if (changed.has(m)) last = m;
    // Active (a change within the hour): every minute. Quiet: doubling to 15.
    interval = changed.has(m) || m - last < 60 ? 1 : Math.min(interval * 2, 15);
    next = m + interval;
  }
  // With the probes, GraphQL goes only to the changes, plus one safety poll an hour.
  const probed = new Set([...changed, Math.min(...polls)]);
  return { polls: polls.size, probed: probed.size, changed: changed.size, per: 4 + (EPIC_POINTS[id] ?? 0) };
});

const sum = (f) => rows.reduce((s, r) => s + f(r), 0);
console.log(`${rows.length} repos, ${sum((r) => r.changed)} minutes with a change`);
console.log(`today:       ${sum((r) => r.polls)} polls, ${sum((r) => r.polls * r.per)} points`);
console.log(`with probes: ${sum((r) => r.probed)} polls, ${sum((r) => r.probed * r.per)} points`);
