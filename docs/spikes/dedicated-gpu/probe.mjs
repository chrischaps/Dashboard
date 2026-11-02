/* global process, WebSocket, fetch, console */
// Talks to a spike shell's WebView2 over DevTools. usage: node probe.mjs <port> <gpu|page|webgl|still|move>
const [port, cmd] = process.argv.slice(2);
const base = `http://127.0.0.1:${port}`;

function client(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    }
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  return {
    async send(method, params = {}) {
      await open;
      const n = ++id;
      ws.send(JSON.stringify({ id: n, method, params }));
      return new Promise((res) => waiting.set(n, res));
    },
    close: () => ws.close(),
  };
}

async function evaluate(expression) {
  const pages = await (await fetch(`${base}/json/list`)).json();
  const page = pages.find((p) => p.type === 'page');
  if (!page) return { error: 'no page' };
  const c = client(page.webSocketDebuggerUrl);
  const r = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  c.close();
  return r.result?.result?.value ?? { error: JSON.stringify(r) };
}

let out;
if (cmd === 'gpu') {
  const v = await (await fetch(`${base}/json/version`)).json();
  const c = client(v.webSocketDebuggerUrl);
  const info = (await c.send('SystemInfo.getInfo')).result;
  const procs = (await c.send('SystemInfo.getProcessInfo')).result;
  c.close();
  const hex = (n) => n?.toString(16);
  out = {
    browser: v.Browser,
    devices: info?.gpu?.devices?.map((d) => ({
      vendor: hex(d.vendorId),
      device: hex(d.deviceId),
      string: d.deviceString,
      driver: d.driverVersion,
      active: d.active,
    })),
    glRenderer: info?.gpu?.auxAttributes?.glRenderer,
    gpuPid: procs?.processInfo?.find((p) => p.type === 'GPU')?.id,
    commandLine: info?.commandLine?.match(/--(force_[a-z_]+|use-angle=[a-z0-9]+|use-adapter-luid=\S+)/g),
  };
} else if (cmd === 'page') {
  out = await evaluate(`new Promise((done) => {
    let frames = 0; const start = performance.now();
    const tick = () => { frames++; if (performance.now() - start < 1000) requestAnimationFrame(tick); else finish(); };
    const finish = () => done({
      href: location.origin + location.pathname,
      vis: document.visibilityState,
      dataVis: document.documentElement.dataset.visibility ?? null,
      panes: document.querySelectorAll('.pane-frame').length,
      traces: document.querySelectorAll('.trace').length,
      running: document.getAnimations().filter((a) => a.playState === 'running').length,
      size: innerWidth + 'x' + innerHeight + '@' + devicePixelRatio,
      css: [...document.styleSheets].map((s) => (s.href || '').split('/').pop()).filter(Boolean),
      frames: Math.round(frames / ((performance.now() - start) / 1000)),
    });
    if (document.visibilityState === 'hidden') { finish(); } else requestAnimationFrame(tick);
    setTimeout(finish, 2500);
  })`);
} else if (cmd === 'webgl') {
  out = await evaluate(`(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return { renderer: null };
    const d = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { renderer };
  })()`);
} else if (cmd === 'still' || cmd === 'move') {
  const css = "*,*::before,*::after{animation-play-state:paused !important}";
  out = await evaluate(
    cmd === 'still'
      ? `(() => { let s = document.getElementById('spike-still'); if (!s) { s = document.createElement('style'); s.id = 'spike-still'; s.textContent = ${JSON.stringify(css)}; document.head.append(s); } return { still: true, running: document.getAnimations().filter((a) => a.playState === 'running').length }; })()`
      : `(() => { document.getElementById('spike-still')?.remove(); return { still: false, running: document.getAnimations().filter((a) => a.playState === 'running').length }; })()`,
  );
}
console.log(JSON.stringify(out));
