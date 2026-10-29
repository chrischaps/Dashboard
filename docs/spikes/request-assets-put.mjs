// Spike #102: put one file on the orphan branch signal/request-assets through the API, with no
// checkout touched. For #106 to start from (see docs/spikes/request-images.md).
//
// The contents API can't make an orphan branch, so the first file goes in by git data (blob, tree,
// a commit with no parent, then the ref). Later files go through `PUT /contents`, one commit each.
// It prints the commit SHA; embed the image pinned to it, never to the branch name.
//
//   node docs/spikes/request-assets-put.mjs <owner/repo> <local file> <path on the branch>
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Signal's own subprocess rule (DESIGN §5): execa with argument arrays, never a shell.
const signald = resolve(import.meta.dirname, '../../apps/signald');
const { execa } = await import(pathToFileURL(`${signald}/node_modules/execa/index.js`).href);

const [repo, file, path] = process.argv.slice(2);
if (!path) throw new Error('usage: request-assets-put.mjs <owner/repo> <local file> <path on the branch>');
const BRANCH = 'signal/request-assets';
const input = join(mkdtempSync(join(tmpdir(), 'request-assets-')), 'body.json');

// gh with an argument array, never a shell; JSON bodies go in by file, they can be megabytes of base64.
const gh = async (args, body) => {
  if (body !== undefined) {
    writeFileSync(input, JSON.stringify(body));
    args = [...args, '--input', input];
  }
  return JSON.parse((await execa('gh', ['api', ...args])).stdout);
};
const content = readFileSync(file).toString('base64');

let exists = true;
try {
  await gh([`repos/${repo}/git/ref/heads/${BRANCH}`]);
} catch {
  exists = false;
}

let commit;
if (!exists) {
  const blob = await gh(['-X', 'POST', `repos/${repo}/git/blobs`], { encoding: 'base64', content });
  const tree = await gh(['-X', 'POST', `repos/${repo}/git/trees`], { tree: [{ path, mode: '100644', type: 'blob', sha: blob.sha }] });
  commit = (await gh(['-X', 'POST', `repos/${repo}/git/commits`], { message: `request asset: ${path}`, tree: tree.sha, parents: [] })).sha;
  await gh(['-X', 'POST', `repos/${repo}/git/refs`], { ref: `refs/heads/${BRANCH}`, sha: commit });
} else {
  commit = (await gh(['-X', 'PUT', `repos/${repo}/contents/${path}`], { message: `request asset: ${path}`, content, branch: BRANCH })).commit.sha;
}
console.log(JSON.stringify({ commit, path, embed: `https://github.com/${repo}/blob/${commit}/${path}?raw=true` }));
