// Drive a local headless Edge or Chrome over the DevTools protocol, using only Node
// built-ins (Node 22+ has a global WebSocket). Used to make the README media and to
// check for console errors. Not part of the app or the test suite.
//
// node tools/capture.mjs shot <url> <out.png> [width] [height] [scale]
// node tools/capture.mjs frames <url> <outdir> <count> <framesPerShot> [width] [height]
// node tools/capture.mjs perf <url> [seconds]
//
// The README GIF: frames mode at 1280x720 (80 shots, 6 frames apart, canyon preset,
// SETUP='window.__delta.setProfile(20, 150, 236, 120)'), then ffmpeg at 10 fps:
// scale=960:540, palettegen stats_mode=full, paletteuse dither=bayer:bayer_scale=5.
// Ordered dither keeps the flat panels free of crawling noise and stays near 4 MB.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = process.env;
const BROWSERS = [
  env.BROWSER,
  ...[env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean).flatMap((root) => [
    join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ]),
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(width, height, gpu) {
  const exe = BROWSERS.find((p) => existsSync(p));
  if (!exe) throw new Error('no Chromium-based browser found; set BROWSER');
  const port = 9300 + Math.floor(Math.random() * 500);
  const profile = mkdtempSync(join(tmpdir(), 'delta-cap-'));
  const args = [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', `--window-size=${width},${height}`,
    ...(gpu ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
    'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: 'ignore' });
  let ws;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) { ws = page.webSocketDebuggerUrl; break; }
    } catch { /* not up yet */ }
    await sleep(150);
  }
  if (!ws) { proc.kill(); throw new Error('browser did not start'); }
  const sock = new WebSocket(ws);
  await new Promise((res, rej) => { sock.onopen = res; sock.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const errors = [];
  sock.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      errors.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const mid = ++id;
    pending.set(mid, { res, rej });
    sock.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  const close = async () => {
    try { await send('Browser.close'); } catch { /* already gone */ }
    sock.close();
    await sleep(300);
    proc.kill();
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* locked, harmless */ }
  };
  return { send, close, errors };
}

async function open(b, url, width, height, scale = 1) {
  const mobile = width < 600;
  await b.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
  if (mobile) await b.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  if (env.DARK === '1') await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await b.send('Page.navigate', { url });
  for (let i = 0; i < 200; i++) {
    const r = await b.send('Runtime.evaluate', { expression: 'document.documentElement.dataset.ready === "1" || (document.readyState === "complete" && !location.search.includes("demo=1"))', returnByValue: true });
    if (r.result.value) break;
    await sleep(100);
  }
  await sleep(250);
}

const evaluate = async (b, expression) => (await b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;

async function shot(b, out) {
  const r = await b.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(r.data, 'base64'));
}

const [mode, url, ...rest] = process.argv.slice(2);
const gpu = process.env.GPU === '1';
if (mode === 'shot') {
  const [out, w = '1280', h = '720', scale = '1'] = rest;
  const b = await launch(Number(w), Number(h), gpu);
  await open(b, url, Number(w), Number(h), Number(scale));
  if (env.SETUP) { await evaluate(b, env.SETUP); await sleep(200); }
  await shot(b, out);
  console.log('renderer:', await evaluate(b, "document.getElementById('stRenderer')?.textContent"));
  if (process.env.EVAL) console.log('eval:', await evaluate(b, process.env.EVAL));
  console.log(b.errors.length ? b.errors.join('\n') : 'no console errors');
  await b.close();
} else if (mode === 'frames') {
  const [outdir, count = '60', per = '10', w = '1280', h = '720'] = rest;
  mkdirSync(outdir, { recursive: true });
  const b = await launch(Number(w), Number(h), gpu);
  await open(b, url, Number(w), Number(h));
  if (env.SETUP) await evaluate(b, env.SETUP);
  for (let k = 0; k < Number(count); k++) {
    if (k > 0) await evaluate(b, `window.__delta.advance(${Number(per)})`);
    await shot(b, join(outdir, `f${String(k).padStart(4, '0')}.png`));
  }
  console.log(b.errors.length ? b.errors.join('\n') : 'no console errors');
  await b.close();
} else if (mode === 'perf') {
  const [seconds = '6'] = rest;
  const b = await launch(1280, 720, gpu);
  await open(b, url, 1280, 720);
  await sleep(Number(seconds) * 1000);
  console.log(await evaluate(b, "['stFps','stFrame','stSim','stRenderer','stGrid'].map(id => id + '=' + document.getElementById(id).textContent).join('  ')"));
  console.log(b.errors.length ? b.errors.join('\n') : 'no console errors');
  await b.close();
} else if (mode === 'interact') {
  // smoke test: real mouse and keyboard input, every tool, max settings, then check health
  const [out] = rest;
  const b = await launch(1280, 720, gpu);
  await open(b, url, 1280, 720);
  const rect = await evaluate(b, "JSON.stringify(document.getElementById('terrain').getBoundingClientRect())");
  const r = JSON.parse(rect);
  const at = (fx, fy) => ({ x: r.left + r.width * fx, y: r.top + r.height * fy });
  const mouse = (type, p, button = 'left', modifiers = 0) => b.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button, buttons: type === 'mouseReleased' ? 0 : (button === 'left' ? 1 : 2), clickCount: 1, modifiers });
  const drag = async (from, to, button = 'left', modifiers = 0) => {
    await mouse('mousePressed', at(...from), button, modifiers);
    for (let k = 1; k <= 12; k++) {
      await mouse('mouseMoved', at(from[0] + ((to[0] - from[0]) * k) / 12, from[1] + ((to[1] - from[1]) * k) / 12), button, modifiers);
      await sleep(16);
    }
    await mouse('mouseReleased', at(...to), button, modifiers);
  };
  const key = async (k) => {
    await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, text: k.length === 1 ? k : undefined });
    await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k });
  };
  await drag([0.2, 0.2], [0.8, 0.3]); // rain
  await drag([0.3, 0.6], [0.5, 0.6], 'right'); // dry
  await key('2'); await drag([0.4, 0.4], [0.6, 0.5]); // raise
  await key('3'); await drag([0.5, 0.7], [0.7, 0.7]); // lower
  await key('4'); await drag([0.2, 0.8], [0.4, 0.8]); // rock
  await key('4'); await drag([0.2, 0.8], [0.3, 0.8], 'left', 1); // soften (Alt)
  await key('5'); await mouse('mousePressed', at(0.5, 0.5)); await mouse('mouseReleased', at(0.5, 0.5)); // spring
  await key('6'); await drag([0.1, 0.5], [0.9, 0.45]); // cross-section
  await key(']'); await key('['); await key('='); await key('-');
  await key('n'); await key(' ');
  await evaluate(b, `for (const [id, v] of [['rain', 1], ['erosion', 3], ['speed', 12], ['sea', 0.7], ['sea', 0]]) { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input')); }`);
  await sleep(4000);
  await key('r');
  await sleep(1500);
  const health = await evaluate(b, `(() => {
    const s = window.__delta?.sim;
    return JSON.stringify({ hash: location.hash, profile: document.getElementById('profileSvg').childElementCount, fps: document.getElementById('stFps').textContent, water: document.getElementById('stWater').textContent });
  })()`);
  console.log('state:', health);
  if (out) await shot(b, out);
  console.log(b.errors.length ? b.errors.join(String.fromCharCode(10)) : 'no console errors');
  await b.close();
} else {
  console.error('usage: capture.mjs shot|frames|perf|interact <url> ...');
  process.exit(2);
}
