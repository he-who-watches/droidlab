// SPDX-License-Identifier: GPL-3.0-only
import { startShirazBrowserSession, inspectApkForBrowser, keyboardEventToLiveCommands } from './vendor/shiraz-runner.js';

export async function start({ apk, canvas, runtime, width, memoryMiB, onStage, log, onExit, wisp, binds, saveBinds }) {
  const apkBytes = new Uint8Array(await apk.arrayBuffer());
  const prepared = await inspectApkForBrowser('.', apkBytes, runtime.version);
  const height = Math.round(width * Math.max(innerHeight, 1) / innerWidth / 2) * 2;
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  let session, painted, failed;
  const first = new Promise((ok, no) => { painted = ok; failed = no; });
  first.catch(() => {});
  let shown = false;
  session = await startShirazBrowserSession({
    base: '.', runtimeSource: runtime, apkBytes, prepared, width, height, memoryMiB,
    artMode: 'auto', cpuCount: 'auto', persistData: true, enableSnapshot: true,
    precompileApk: true, enableGpu: false, wisp, onStage, onLog: log,
    onFrame({ width: w, height: h, data }) {
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ctx.putImageData(new ImageData(data, w, h), 0, 0);
      shown = true; painted();
    },
    onExit() { if (shown) onExit(); else failed(Error('The app exited before drawing a frame.')); }
  });
  let timer;
  try {
    await Promise.race([first, new Promise((_, no) => {
      timer = setTimeout(() => no(Error('No frame after 5 minutes.')), 300000);
    })]);
  } catch (e) { await session.stop({ keepWarm: false }); throw e; }
  finally { clearTimeout(timer); }

  // Every contact is a numbered Android finger with coordinates from 0 to 1.
  const slots = new Map(), pending = new Map();
  let moveTimer = 0;
  const clamp = v => Math.max(0, Math.min(1, v));
  const finger = (kind, id, [x, y]) => session.sendCommand(`finger${kind} ${id} ${clamp(x).toFixed(4)} ${clamp(y).toFixed(4)} ${kind === 'up' ? 0 : 1}`);
  const flush = () => { moveTimer = 0; for (const [id, p] of pending) finger('move', id, p); pending.clear(); };
  const move = (id, p) => { pending.set(id, p); moveTimer ||= setTimeout(flush, 33); };
  const lift = (id, p) => { pending.delete(id); finger('up', id, p); };
  const point = e => {
    const r = canvas.getBoundingClientRect(), k = Math.min(r.width / canvas.width, r.height / canvas.height);
    const w = canvas.width * k, h = canvas.height * k;
    return [(e.clientX - r.left - (r.width - w) / 2) / w, (e.clientY - r.top - (r.height - h) / 2) / h];
  };

  // Controller: buttons tap screen spots, sticks drag, D-pad and Menu send keys.
  const spots = { 0: [.9, .8], 1: [.96, .65], 2: [.83, .65], 3: [.9, .5], 4: [.1, .15], 5: [.9, .15],
    6: [.75, .85], 7: [.8, .45], 10: [.18, .72], 11: [.65, .4], ...binds };
  const keys = { 9: 'Escape', 12: 'ArrowUp', 13: 'ArrowDown', 14: 'ArrowLeft', 15: 'ArrowRight' };
  const held = new Set(), sticks = {};
  let binding = null;
  const tapKey = (name, down) => { for (const c of keyboardEventToLiveCommands({ key: name }, down)) session.sendCommand(c); };
  function stick(button, id, x, y, camera) {
    const centre = spots[button], active = Math.hypot(x, y) > .2;
    let p = sticks[id];
    if (!active) { if (p) lift(id, p); delete sticks[id]; return; }
    if (!p) { p = centre; finger('down', id, p); }
    p = camera ? [p[0] + x * .012, p[1] + y * .02] : [centre[0] + x * .09, centre[1] + y * .16];
    if (camera && Math.hypot(p[0] - centre[0], p[1] - centre[1]) > .2) { lift(id, p); delete sticks[id]; return; }
    sticks[id] = p; move(id, p);
  }
  function gamepad(pad) {
    const view = pad.buttons[8]?.pressed;
    for (let i = 0; i < 16; i++) {
      if (i === 8) continue;
      const down = !!pad.buttons[i]?.pressed;
      if (down === held.has(i)) continue;
      down ? held.add(i) : held.delete(i);
      if (down && view && spots[i]) { binding = i; onStage('Tap the screen where this control should go'); }
      else if (keys[i]) tapKey(keys[i], down);
      else if (i !== 10 && i !== 11 && spots[i]) finger(down ? 'down' : 'up', 10 + i, spots[i]);
    }
    const [lx = 0, ly = 0, rx = 0, ry = 0] = pad.axes;
    stick(10, 8, lx, ly, false); stick(11, 9, rx, ry, true);
  }

  return {
    gamepad,
    pointer(e) {
      let id = slots.get(e.pointerId);
      if (e.type === 'pointerdown') {
        session.resumeAudio();
        if (binding !== null) { spots[binding] = point(e); saveBinds(spots); binding = null; onStage(''); return; }
        id = 0; while ([...slots.values()].includes(id)) id++;
        if (id > 7) return;
        slots.set(e.pointerId, id); finger('down', id, point(e));
      } else if (id === undefined) return;
      else if (e.type === 'pointermove') move(id, point(e));
      else { slots.delete(e.pointerId); lift(id, point(e)); }
    },
    key(e) { for (const c of keyboardEventToLiveCommands(e, e.type === 'keydown')) session.sendCommand(c); },
    resize() {}, suspend() {}, resume() { session.resumeAudio(); },
    stop() { clearTimeout(moveTimer); return session.stop({ keepWarm: true }); }
  };
}
