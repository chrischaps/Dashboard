// Vault (#18): indexes a Vault into a throwaway in-memory store and reports what it found, what
// it read and how long it took. Read-only: it never writes to the folder. Checks every file's
// attributes again afterwards and fails if a cloud-only note was downloaded.
//   --dir <path>   the folder to index (default: `vault` from ~/.signal/config.local.json)
//   --hydrate      read cloud-only notes too, as `hydrateVault: true` would
//   --json         print the result as JSON
// Run: pnpm --filter @signal/signald vault [--dir <path>] [--hydrate] [--json]
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { reconcile } from '../src/collectors/vault.js';
import { expandRoot, loadRegistryConfig } from '../src/registry/config.js';
import { Store } from '../src/store/store.js';
import { isCloudOnly, readAttributes } from '../src/vault/attributes.js';
import { VaultIndex } from '../src/vault/index.js';
import { vaultQuery } from '../src/vault/query.js';

const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const json = process.argv.includes('--json');
const hydrate = process.argv.includes('--hydrate');
const home = process.env.SIGNAL_HOME ?? join(homedir(), '.signal');
const folder = flag('--dir') ?? loadRegistryConfig(home).config.vault;
if (!folder) throw new Error('no Vault is set: pass --dir <path>');
const dir = expandRoot(folder);

const attributeMs: number[] = [];
const timedAttributes = async (d: string) => {
  const t = performance.now();
  const out = await readAttributes(d);
  attributeMs.push(Math.round(performance.now() - t));
  return out;
};

const before = await readAttributes(dir);
if (before === null) throw new Error(`can't read the attributes under ${dir}`);
const cloudBefore = [...before].filter(([, bits]) => isCloudOnly(bits)).map(([p]) => p);

const opened: string[] = [];
const store = Store.open({ path: ':memory:' });
const index = new VaultIndex(store.db);
const result = await reconcile({
  dir,
  hydrate,
  prefixes: [],
  snapshot: store.snapshot(),
  index,
  attributes: timedAttributes,
  read: async (path) => {
    opened.push(path);
    return readFile(path, 'utf8');
  },
  announce: false,
  publish: (events) => store.publishAll(events),
  log: (m) => console.error(m),
});

const after = await readAttributes(dir);
const stillCloud = cloudBefore.filter((p) => isCloudOnly(after?.get(p)));
const q = vaultQuery(store.db, { hydrate });
const report = {
  dir,
  hydrate,
  ...result,
  attributeMs,
  cloudOnlyBefore: cloudBefore.length,
  cloudOnlyAfter: stillCloud.length,
  cloudOnlyOpened: opened.filter((p) => cloudBefore.includes(p)).length,
  bodies: cloudBefore.slice(0, 3).map((p) => ({ path: p, body: q.noteBody(p) })),
};
if (json) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`${dir}`);
  console.log(
    `  ${report.files} notes, ${report.cloudOnlyBefore} cloud-only; read ${report.read} in ` +
      `${report.ms} ms (attributes: ${attributeMs.join(', ')} ms)`,
  );
  console.log(
    `  cloud-only opened: ${report.cloudOnlyOpened}; still cloud-only after: ` +
      `${report.cloudOnlyAfter} of ${report.cloudOnlyBefore}`,
  );
}
store.close();
if (!hydrate && report.cloudOnlyAfter !== report.cloudOnlyBefore) {
  console.error('A cloud-only note was downloaded.');
  process.exit(1);
}
