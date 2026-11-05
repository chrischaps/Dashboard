import { PAIR_PAGE_PATH, type Machine } from '@signal/shared';

/**
 * What a phone sees until it's paired (#247), and where a QR code lands. It has to stand alone:
 * the UI's files are behind the gate. The code rides in the URL's fragment, which never reaches a
 * server or a log, and only this page's POST spends it, so a link preview can't. Labels and names
 * come from a validated config (letters, digits, spaces, dots, dashes), so they're safe to write
 * into the page. A phone that switched here (#248) gets a way back to the machines it came from.
 */
export function pairPage({ label: machine, peers }: Machine): string {
  const elsewhere = peers.map((p) => `<a href="https://${p.host}/">${p.label}</a>`).join(' · ');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Signal · ${machine}</title>
<style>
  :root { --ground: #03060b; --ink: #ddebf5; --muted: #7f96ab; --signal: #5ce1ff; --attention: #ff9f43; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
    background: radial-gradient(ellipse at 45% 30%, #0b1a26 0%, #050a11 55%, var(--ground) 100%);
    color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
  main { width: min(100%, 26rem); padding: 28px 24px; border: 1px solid rgb(92 225 255 / .32);
    background: linear-gradient(160deg, rgb(92 225 255 / .1), rgb(92 225 255 / .03)); backdrop-filter: blur(8px); }
  .mark { margin: 0 0 20px; font-size: 13px; letter-spacing: .28em; color: var(--muted); }
  .mark::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 10px;
    border-radius: 50%; background: var(--dot, var(--muted)); box-shadow: 0 0 12px var(--dot, transparent); }
  h1 { margin: 0 0 8px; font-size: 24px; font-weight: 600; overflow-wrap: anywhere; }
  p { margin: 0; color: var(--muted); }
  .elsewhere { margin-top: 20px; }
  .elsewhere a { display: inline-block; padding: 10px 0; color: var(--signal); }
  body[data-state='pairing'] { --dot: var(--signal); }
  body[data-state='failed'] { --dot: var(--attention); }
</style>
</head>
<body data-state="idle">
<main>
  <p class="mark">SIGNAL</p>
  <h1 id="title">This phone isn't paired with ${machine}</h1>
  <p id="line">On ${machine}, open Signal and press Ctrl K, then choose Pair a phone. Scan the code it shows.</p>
  ${elsewhere && `<p class="elsewhere">Meanwhile, back to ${elsewhere}</p>`}
</main>
<script>
  (async () => {
    const code = location.hash.slice(1);
    if (!code) {
      // Already paired, and here by the back button or an old link: straight in.
      const res = await fetch('/api/health').catch(() => null);
      if (res && res.ok) location.replace('/');
      return;
    }
    history.replaceState(null, '', ${JSON.stringify(PAIR_PAGE_PATH)});
    const say = (state, title, line) => {
      document.body.dataset.state = state;
      document.getElementById('title').textContent = title;
      document.getElementById('line').textContent = line;
    };
    say('pairing', 'Pairing with ${machine}…', 'One moment.');
    try {
      const res = await fetch(${JSON.stringify(PAIR_PAGE_PATH)}, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (res.ok) return location.replace('/');
      say('failed', 'That code has run out', 'Codes work once, for five minutes. Make a new one on ${machine} and scan it.');
    } catch {
      say('failed', "Couldn't reach ${machine}", 'Check that Tailscale is on, on this phone, and try again.');
    }
  })();
</script>
</body>
</html>
`;
}
