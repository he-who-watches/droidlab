import { db, get, set } from './storage.js';
import { inspect } from './apk.js';
import { loadEngine } from './runtime.js';
const $ = s => document.querySelector(s);
const player = $('#player'), canvas = $('canvas'), overlay = $('#exit');
let app = null, busy = false, hold, run = 0, frame = 0, padFrame = 0;
const moves = new Map();
const say = t => { $('#status').textContent = t; };
const show = running => { player.hidden = !running; $('#library').hidden = running; };

async function list() {
  const ids = await db(['apps'], 'readonly', o => o('apps').getAllKeys());
  const items = await Promise.all(ids.map(async id => {
    const m = await get('apps', id), li = document.createElement('li');
    const info = document.createElement('small');
    info.textContent = `${m.package} | ${m.versionName ?? '?'} | ${m.abis.join(', ') || 'DEX only'} | ${m.status}`;
    const run = Object.assign(document.createElement('button'), { textContent: 'Open', onclick: () => launch(id) });
    const del = Object.assign(document.createElement('button'), { textContent: 'Delete', onclick: async () => {
      if (del.textContent === 'Delete') return void (del.textContent = 'Tap again to delete');
      await db(['apps', 'files'], 'readwrite', o => { o('apps').delete(id); o('files').delete(id); });
      list();
    } });
    li.append(typeof m.label === 'string' ? m.label : m.package, info, run, ' ', del);
    return li;
  }));
  $('#apps').replaceChildren(...items);
  const est = await navigator.storage?.estimate?.();
  if (est) $('#usage').textContent = `Using about ${Math.ceil(est.usage / 1e6)} MB of browser storage.`;
}

async function launch(id) {
  if (busy || app) return;
  busy = true; say('Starting…');
  const mine = ++run;
  try {
    const [meta, apk, engine] = await Promise.all([get('apps', id), get('files', id), loadEngine()]);
    if (mine !== run) return;
    if (!meta || !apk) { await set('prefs', 'last', null); throw Error('That app is no longer installed.'); }
    if (meta.status.startsWith('Unsupported')) throw Error(meta.status);
    // If iOS kills the tab during startup, this flag stops a relaunch loop.
    await set('prefs', 'starting', true);
    show(true); resize();
    let tail = '';
    const wisp = $('#wisp').value.trim();
    if (wisp && !wisp.startsWith('wss://')) throw Error('The relay address must start with wss://');
    const binds = await get('prefs', 'binds:' + meta.package);
    const started = await engine.start({
      apk, canvas, runtime: engine.runtime,
      width: Number($('#width').value), memoryMiB: Number($('#memory').value),
      wisp, binds, saveBinds: v => set('prefs', 'binds:' + meta.package, v),
      onStage: t => { $('#boot').textContent = t; },
      log: t => { tail = (tail + t).slice(-300); },
      onExit: () => { $('#quit').click(); say(`App stopped. ${tail}`); }
    });
    $('#boot').textContent = '';
    if (mine !== run) return void await started.stop(); // cancelled during startup
    app = started;
    resize(); pollPads();
    if (document.hidden) app.suspend();
    await set('prefs', 'last', id);
    say('');
  } catch (e) { if (mine === run) { show(false); say(e.message); } }
  finally { busy = false; await set('prefs', 'starting', false); }
}

// At most one resize and one move per finger each frame; DPR capped to limit pixel work.
function resize() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => app?.resize(innerWidth, innerHeight, Math.min(devicePixelRatio, 1.5)));
}
addEventListener('resize', resize);
let moveFrame = 0;
function flush() {
  cancelAnimationFrame(moveFrame); moveFrame = 0;
  for (const e of moves.values()) app?.pointer(e);
  moves.clear();
}
canvas.addEventListener('pointermove', e => {
  moves.set(e.pointerId, e);
  moveFrame ||= requestAnimationFrame(flush);
});
for (const type of ['pointerdown', 'pointerup', 'pointercancel'])
  canvas.addEventListener(type, e => { flush(); app?.pointer(e); });
for (const type of ['keydown', 'keyup']) addEventListener(type, e => app?.key(e));
// Gamepads are polled only while an app runs and the engine accepts them.
function pollPads() {
  cancelAnimationFrame(padFrame);
  if (!app?.gamepad) return;
  for (const pad of navigator.getGamepads?.() ?? []) if (pad) app.gamepad(pad);
  padFrame = requestAnimationFrame(pollPads);
}
// Exit gesture: hold three fingers for 1 second.
for (const type of ['touchstart', 'touchend', 'touchcancel'])
  canvas.addEventListener(type, e => {
    e.preventDefault();
    clearTimeout(hold);
    if (e.touches.length === 3) hold = setTimeout(() => { overlay.hidden = false; }, 1000);
  }, { passive: false });
$('#resume').onclick = () => { overlay.hidden = true; };
$('#quit').onclick = async () => {
  run++; cancelAnimationFrame(padFrame); moves.clear();
  try { await app?.stop(); } finally {
    app = null; overlay.hidden = true; show(false);
    await set('prefs', 'last', null); list();
  }
};
document.addEventListener('visibilitychange', () => document.hidden ? app?.suspend() : app?.resume());

$('#wipe').onclick = async e => {
  const b = e.target;
  if (b.textContent === 'Clear all data') return void (b.textContent = 'Tap again to erase everything');
  await db(['apps', 'files', 'prefs'], 'readwrite', o => ['apps', 'files', 'prefs'].forEach(n => o(n).clear()));
  const runner = await import('./vendor/shiraz-runner.js');
  await runner.clearPersistentStorage().catch(e => say(e.message));
  b.textContent = 'Clear all data'; list();
};
for (const id of ['width', 'memory', 'wisp']) {
  const el = $('#' + id);
  get('prefs', id).then(v => { if (v) el.value = v; });
  el.onchange = () => set('prefs', id, el.value);
}
$('#file').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  say('Inspecting…');
  try {
    const meta = await inspect(file);
    await db(['apps', 'files'], 'readwrite', o => { o('apps').put(meta, meta.package); o('files').put(file, meta.package); });
    navigator.storage?.persist?.();
    say(`Imported ${meta.package}.`); list();
  } catch (err) {
    say(err.name === 'QuotaExceededError' ? 'Not enough storage. Delete an app and retry.' : err.message);
  }
};

// Reload once so the service worker can enable multi-core isolation.
navigator.serviceWorker?.register('./sw.js').then(() => navigator.serviceWorker.ready).then(() => {
  if (!crossOriginIsolated && !sessionStorage.reloaded) { sessionStorage.reloaded = 1; location.reload(); }
});
(async () => {
  await list();
  for (const id of ['width', 'memory', 'wisp']) $('#' + id).value = (await get('prefs', id)) ?? $('#' + id).value;
  const last = await get('prefs', 'last');
  if (last && !(await get('prefs', 'starting'))) launch(last);
})().catch(e => say(e.message));
addEventListener('gamepaddisconnected', () => app?.gamepad?.({ buttons: [], axes: [0, 0, 0, 0] }));
