/** A remote as a page: `https://…/x.git` and `git@host:owner/x.git` both become `https://host/owner/x`. */
export function webUrl(remote: string | null): string | null {
  if (!remote) return null;
  const ssh = /^git@([^:]+):(.+?)(\.git)?$/.exec(remote);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return /^https?:\/\//.test(remote) ? remote.replace(/\.git$/, '') : null;
}
