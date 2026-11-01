// Seeds a Field like #233's: ten panes at all four depths, nine working sessions, six links.
// usage (cwd apps/signald): node --import tsx <this> <repo root> <db path>
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const [repo, db] = process.argv.slice(2);
const { Store } = await import(pathToFileURL(join(repo!, 'apps/signald/src/store/store.ts')).href);
const store = Store.open({ path: db! });
const now = new Date().toISOString();
const names = ['Courtyard', 'Lantern', 'Bell Tower', 'Map Room', 'Gate', 'North Wall', 'Orchard', 'Cistern', 'Loom', 'Kiln'];
const ids = names.map((n) => `seed/${n.toLowerCase().replace(' ', '-')}`);
names.forEach((name, i) => {
  store.publish({
    kind: 'project.upserted',
    project: {
      id: ids[i],
      name,
      path: `~/dev/${name}`,
      remote: null,
      aliases: [],
      hidden: false,
      links: i < 6 ? [ids[(i + 3) % 10]] : [],
    },
  });
  if (i < 9)
    store.publish({
      kind: 'session.status',
      session: {
        sessionId: `seed-${i}`,
        pid: null,
        projectId: ids[i],
        cwd: `~/dev/${name}`,
        kind: 'local',
        name: `${name} #${i + 1}`,
        status: 'working',
        issueN: i + 1,
        rssBytes: 300 * 1024 * 1024,
        startedAt: now,
        seenAt: now,
      },
    });
});
store.close();
console.log('seeded', names.length, 'panes');
