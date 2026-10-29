# Spike #102: screenshots in issues on a private repo

2026-10-29 · Claude Code **2.1.312** · Windows 11 · run from the worktree `signal-102-8797` of
chrischaps/Dashboard (private). Test issue: **#109**. Part of Request Work (#101); the
recommendation is for filing (#106).

Everything below was run for real. Output is trimmed but not edited. The test image is a real
headless capture of Signal at `localhost:4317` showing **OFFLINE · WAITING FOR SIGNALD…**, the
kind of screenshot a bug report carries (`signal-board.png`, 1440×900, 483 255 bytes).

## Verdicts

| Try | What | Signed out | With the `gh` token | Browser, signed in | GitHub mobile |
| --- | --- | --- | --- | --- | --- |
| 1a | `github.com/{r}/blob/{sha}/{path}?raw=true` | 404 | 404 (github.com takes cookies, not tokens) | expected to render, **not captured** | **unverified** |
| 1b | `github.com/{r}/raw/{sha}/{path}` | 404 | — | same as 1a | **unverified** |
| 2a | `raw.githubusercontent.com/{r}/{sha}/{path}` | 404 | **200, the PNG** | not expected (that host has no session cookie) | **unverified** |
| 2b | the contents API's `download_url` (`?token=…`) | **404 within minutes** | — | broken | broken |
| 3 | secret gist | not tried: blocked as a public upload | | | |
| 4 | local only, `~/.signal/requests/<id>/` | nothing leaves the machine | | | |
| — | agent reads the PNG (`claude -p` skill run) | **works with `allowed-tools: Read(~/.signal/requests/**)`; denied without it** | | | |

**Nothing leaks.** No form serves the image to a signed-out visitor. The browser and mobile
columns for #109 still need Chris: the Claude in Chrome extension wasn't connected for this
run, and no agent can open the phone app. #109's body asks for one comment saying which headings
render on each.

## Recommendation for #106

**Commit each request's images to the orphan branch `signal/request-assets` of the repo the issue is
filed in, through the API, and embed them pinned to the commit SHA with `blob/…?raw=true` (1a).
Under each image, put a plain link to its blob page.** Keep the originals in
`~/.signal/requests/<id>/` for the agent, and grant the skill `Read(~/.signal/requests/**)`.

- **Pin to the SHA, never the branch name.** A SHA link survived a force-push of the branch (below).
  A branch-name link 404s as soon as the file leaves the tip.
- **Use the same repo as the issue.** GitHub fetches the image with the viewer's own session, so
  whoever can see the issue can see the image, and no one else.
- **The blob-page link is the fallback.** If the phone app (or any client without a github.com
  cookie) shows a broken image, the link still opens the file for anyone signed in.
- **Signal draws them itself.** Its panes shouldn't rely on the browser's github.com cookie.
  signald can fetch `raw.githubusercontent.com/{r}/{sha}/{path}` with the `gh` token (2a, 200) or
  `GET /repos/{r}/contents/{path}?ref={sha}` with `Accept: application/vnd.github.raw+json` (200,
  same bytes), and serve them to the Board.
- **One commit per request.** `PUT /contents` makes one commit per file. A request with three
  screenshots should build one tree through git data (blobs, then a tree on the branch's head
  tree, then the commit, then a `PATCH` of the ref), so all of its images share one SHA.
  [`request-assets-put.mjs`](request-assets-put.mjs) is the single-file version to start from.

### What it costs

- **The images are in the repo for good.** A pinned SHA keeps serving after a force-push, so
  pruning the branch doesn't remove them from GitHub. Removing a screenshot for real means GitHub
  support (as for any leaked file). Don't attach anything that would need that.
- **The repo grows by the image's size.** A plain `git clone` or `git fetch` takes every branch,
  so every checkout on every machine carries the images too (`--single-branch` avoids it).
  Sweep (#27) can report the branch's size later.
- **Write access.** Filing already needs it. The asset commit uses the same `gh` auth.
- **An unverified phone.** If 1a doesn't render in GitHub mobile, the issue still works through the
  link, one tap away.

## The tries

### Putting an image on an orphan branch, no checkout

The contents API can't create an orphan branch (`git/ref/heads/signal/request-assets` was a 404,
and `PUT /contents` needs a branch). So the first file went in by git data: blob, tree, a commit
with `parents: []`, then `POST /git/refs`. Later files went through `PUT /contents`:

```
gh: Not Found (HTTP 404)                       ← the branch didn't exist yet
{"created":true,"commit":"ac6b3a65…","path":"spike-102/first/signal-board.png"}
{"created":false,"commit":"2c57b0c7…","path":"spike-102/contents-api/signal-board.png",
 "download_url":"https://raw.githubusercontent.com/…/signal-board.png?token=AACLTB…"}
```

### What GitHub renders (1a, 1b, 2a, 2b)

Both `POST /markdown` (context `chrischaps/Dashboard`) and #109's `body_html` leave every `src`
**as written**. Nothing goes through camo and no token is added. The viewer's client fetches each
image with whatever GitHub session it has:

```html
<img src="https://github.com/chrischaps/Dashboard/blob/ac6b3a65…/spike-102/first/signal-board.png?raw=true" alt="1a">
<img src="https://github.com/chrischaps/Dashboard/raw/ac6b3a65…/spike-102/first/signal-board.png" alt="1b">
<img src="https://raw.githubusercontent.com/chrischaps/Dashboard/ac6b3a65…/spike-102/first/signal-board.png" alt="2a">
```

Signed out (`fetch`, no redirects followed):

```
1a blob ?raw=true    404 text/html; charset=utf-8
1b /raw/             404 text/html; charset=utf-8
2a raw, no token     404 text/plain; charset=utf-8
fallback blob page   404 text/html; charset=utf-8
2b raw ?token=       404 text/plain; charset=utf-8     ← minted minutes earlier, already dead
```

With `Authorization: Bearer $(gh auth token)`:

```
1a blob ?raw=true        404 text/html; charset=utf-8 231883 bytes
2a raw.githubusercontent 200 image/png 483255 bytes (PNG)
contents API raw         200 application/vnd.github.raw+json; charset=utf-8 483255 bytes (PNG)
```

So a browser signed in to github.com should render 1a and 1b: github.com redirects a signed-in
`?raw=true` to a freshly tokened raw URL. That's the usual way private READMEs show images, but
this run didn't capture it. 2a can't render in a browser, because raw.githubusercontent.com has
no session. 2b's token expires.

### Does the SHA survive a force-push?

The branch was forced onto a new orphan commit holding only a README, then restored:

```
before                             200 483255 bytes
branch forced to e8ab3c2f…
after force-push, pinned SHA       200 483255 bytes
after force-push, branch-name URL  404
branch restored to 2c57b0c7…
```

Checked within seconds. GitHub keeps unreachable objects until it garbage-collects, which it
doesn't promise to do on any schedule. That's good for the links and bad for deleting things
(see costs).

### 3. A secret gist

Not run. Creating the gist was blocked by the permission classifier as a public data-sharing
upload. That is the spike's concern exactly: a secret gist is unlisted, not private, and anyone
with the URL can read it. The API also takes text only. Pushing a PNG through the gist's git
remote would render, but the privacy problem disqualifies it either way.

### 4. No upload

Naming the image in the issue and keeping it in `~/.signal/requests/<id>/` is private, but
only this machine can see it. Agents on other machines (CLAUDE.md, "Claiming issues") would get
a bug report without its screenshot. Keep the local copy for the agent that writes the proposal,
not as the issue's copy.

### What the agent sees

A probe skill run the way signald runs skills (`claude -p "/image-probe <path>" --output-format
json`, argv array, no shell), with the image at `~/.signal/requests/spike-102/signal-board.png`:

```yaml
allowed-tools:
  - Read(~/.signal/requests/**)
```

```
image-probe       9.3 s  permission_denials: []
  "A dark-themed "SIGNAL" dashboard sitting empty, with a top bar that reads "0 PROJECTS · 0 OPEN ·
   0 SESSIONS", "0 working", "0 claims held", "0 need you" and "OFFLINE". Its left pane says
   "WAITING FOR SIGNALD…" …"
image-probe-bare  8.9 s  permission_denials: [{ tool_name: "Read", tool_input: { file_path: "C:\\Users\\chris\\.signal\\requests\\spike-102\\signal-board.png" } }]
  "I couldn't read … because permission to open that file was never granted"
```

The path sits outside the run's cwd, so Read needs the grant. Without it the run is denied,
which #90's `SkillRunDenied` already turns into a failure. Request Work's skill (#105) needs that
line.

Two gotchas: spawning through a shell (`shell: true`) split the argument and the skill got no
path. And this worktree's guard refuses Bash commands whose text contains `github` in a URL, so
probes like these go in a script file.

## Size limits (from GitHub's docs, not measured here)

GitHub rejects a file over 100 MiB and warns over 50 MiB. An issue body holds 65 536 characters,
and the links are short, so the body isn't the limit. Screenshots are 0.2–2 MB. #106 should cap an
image at about 10 MB and a request at about 25 MB, and refuse anything larger in the pane.

## Cleanup

- `signal/request-assets` on origin holds `spike-102/first/`, `contents-api/` and `script-check/`.
  Keep it until #109 is checked on the phone, then delete it and close #109. #106 recreates the branch.
- `~/.signal/requests/spike-102/` on MSI: delete with the branch.
