#!/usr/bin/env node
// Spike #251: how much of a Signal snapshot is this machine's, and how much every machine shares.
//
//   node docs/spikes/one-signal-snapshot.mjs                  # this machine's Signal on 4317
//   node docs/spikes/one-signal-snapshot.mjs --save snap.json # and keep the snapshot
//   node docs/spikes/one-signal-snapshot.mjs --file snap.json # classify a saved one
//
// Reads the first `snapshot` event of GET /events with the token in ~/.signal/token, the same
// way the web app does, then sorts every slice (and the few fields inside a shared slice that
// are local) into three groups:
//   local   only this machine can know it: sessions, worktrees, runs, usage, disk, build...
//   shared  the same on every machine with the same repos: issues, PRs, CI, claims, the Vault
//   mixed   a shared thing carrying a local field (a project's path, an issue's local session)
// Sizes are the JSON bytes of each slice, which is what the wire and the store carry.

import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function fetchSnapshot(base) {
  const token = readFileSync(join(homedir(), '.signal', 'token'), 'utf8').trim();
  const ctl = new AbortController();
  const res = await fetch(`${base}/events`, {
    headers: { 'x-signal-token': token, accept: 'text/event-stream' },
    signal: ctl.signal,
  });
  if (!res.ok) throw new Error(`GET /events: ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error('stream ended before a snapshot');
    buf += dec.decode(value, { stream: true });
    const end = buf.indexOf('\n\n');
    if (end < 0) continue;
    const block = buf.slice(0, end);
    if (!/^event: snapshot/m.test(block)) {
      buf = buf.slice(end + 2);
      continue;
    }
    const data = block
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    ctl.abort();
    return JSON.parse(data);
  }
}

// Where each top-level slice lives. `why` is what decides it.
const SLICES = {
  sessions: ['local', 'Claude processes on this machine'],
  worktrees: ['local', 'folders on this disk'],
  git: ['local', "this clone's branch, dirty files, ahead/behind"],
  runs: ['local', 'skill runs this daemon started'],
  usage: ['local', "this machine's status-line readings"],
  build: ['local', 'the commit this daemon runs'],
  disk: ['local', "this machine's drive"],
  sources: ['local', "this daemon's collectors' health"],
  skills: ['local', 'skills installed on this machine'],
  issues: ['shared', 'GitHub'],
  pulls: ['shared', 'GitHub'],
  ci: ['shared', 'GitHub Actions'],
  notes: ['shared', 'the Vault, synced by OneDrive'],
  github: ['shared', "the account's hour (signalUsed inside it is local)"],
  projects: ['mixed', 'the repo is shared; its path and which ones exist are local'],
  stream: ['mixed', 'a log of both kinds'],
  cursor: ['local', "this store's event id"],
};

// Which Stream rows come from local sources. The rest come from GitHub, claims or the Vault.
const LOCAL_STREAM = /^(session\.|worktree\.|git\.|run\.|usage\.|build\.|disk\.|source\.|skills\.)/;

const bytes = (v) => Buffer.byteLength(JSON.stringify(v ?? null));
const count = (v) => (v && typeof v === 'object' ? Object.keys(v).length : v == null ? 0 : 1);

const snap = arg('--file')
  ? JSON.parse(readFileSync(arg('--file'), 'utf8'))
  : await fetchSnapshot(arg('--base') ?? 'http://127.0.0.1:4317');
if (arg('--save')) writeFileSync(arg('--save'), JSON.stringify(snap));

const rows = [];
const totals = { local: 0, shared: 0, mixed: 0 };
for (const [key, value] of Object.entries(snap)) {
  const [where, why] = SLICES[key] ?? ['unknown', 'not classified'];
  const b = bytes(value);
  rows.push({ key, where, n: count(value), bytes: b, why });
  totals[where] = (totals[where] ?? 0) + b;
}

// The Stream, split row by row.
const stream = snap.stream ?? [];
const streamLocal = stream.filter((e) => LOCAL_STREAM.test(e.kind ?? e.event?.kind ?? ''));
// A project: which fields are local.
const projects = Object.values(snap.projects ?? {});
const projectKeys = [...new Set(projects.flatMap((p) => Object.keys(p)))].sort();

const all = Object.values(totals).reduce((a, b) => a + b, 0);
const pct = (x) => `${((100 * x) / all).toFixed(0)}%`;
console.log(`snapshot: ${(all / 1024).toFixed(0)} KB, cursor ${snap.cursor}`);
console.log('| slice | where | n | KB | why |');
console.log('| --- | --- | --- | --- | --- |');
for (const r of rows.sort((a, b) => b.bytes - a.bytes))
  console.log(`| \`${r.key}\` | ${r.where} | ${r.n} | ${(r.bytes / 1024).toFixed(1)} | ${r.why} |`);
console.log();
for (const [k, v] of Object.entries(totals)) console.log(`${k}: ${(v / 1024).toFixed(0)} KB (${pct(v)})`);
console.log(`stream: ${stream.length} rows, ${streamLocal.length} from local sources`);
const kinds = {};
for (const e of stream) kinds[e.kind ?? '?'] = (kinds[e.kind ?? '?'] ?? 0) + 1;
console.log('stream kinds:', JSON.stringify(kinds));
console.log(`projects: ${projects.length}, fields: ${projectKeys.join(', ')}`);
const issueKeys = [...new Set(Object.values(snap.issues ?? {}).flatMap((i) => Object.keys(i)))].sort();
console.log(`issue fields: ${issueKeys.join(', ')}`);
const sessionKeys = [...new Set(Object.values(snap.sessions ?? {}).flatMap((s) => Object.keys(s)))].sort();
console.log(`session fields: ${sessionKeys.join(', ')}`);
const wtKeys = [...new Set(Object.values(snap.worktrees ?? {}).flatMap((s) => Object.keys(s)))].sort();
console.log(`worktree fields: ${wtKeys.join(', ')}`);
