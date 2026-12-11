// ============================================================
//  엔진 — 이동, 카메라(화면 꽉 채우기), 맵 이동, 대화·연출, 수첩, 인물
// ============================================================
(() => {
  const EDIT = false;   // 공개판: 편집기·맵 이동 없음
  const FXED = false;
  const FXED_EARLY = FXED;          // 움직임 편집기
  const MARKED = false;   // 공개판: 느낌표 편집기 없음
  const DEBUG = false;
  addEventListener('hashchange', () => location.reload());   // 주소 끝 #mark 등을 바꾸면 바로 다시 열기
  const SIDE_SPEED = 330, TOP_SPEED = 190;
  const RUN_MULT = 1.5;                      // 달리기 배율   // 이동 속도 (배경 픽셀 / 초)
  const SIDE_CHAR = 2.28, TOP_CHAR = 0.85;   // 캐릭터 크기 (기준: 칸 96px일 때의 배율)
  const TOP_VIEW_TILES = 7.5;                // 실내에서 화면 세로에 보이는 칸 수
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  let CW = 0, CH = 0, DPR = 1;
  const $ = id => document.getElementById(id);

  // ---------------- state ----------------
  const S = {
    map: null, mapId: null,
    hero: { x: 0, y: 0, dir: 'down', moving: false, anim: 0 },
    look: START.look,
    cam: { x: 0, y: 0 }, scale: 1,
    st: { step: 0, flags: {}, count: {}, notes: [], hidden: {}, tint: null },
    dialog: null, overlay: null, busy: 0,
    fade: 0, fading: null, started: false, t: 0,
    off: {},                                  // npc 이동 연출용 오프셋
    npcDir: {},                               // npc가 바라보는 방향
  };
  window.GAME = S;

  const stX = e => e.clientX - document.getElementById('stage').getBoundingClientRect().left;
  const stY = e => e.clientY - document.getElementById('stage').getBoundingClientRect().top;
  // 전체 화면 (F) — 무대는 늘 16:9 그대로
  let FS_SELF = false, FS_WARNED = false;
  let FS_WANT = true;   // 기본: 전체 화면으로 즐기기 (설정에서 끌 수 있음)
  try { FS_WANT = localStorage.getItem('whoami-full') !== '0'; } catch (e) {}
  const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  // 브라우저는 클릭·키 입력 순간에만 전체 화면을 허락해서, 시작·계속하기를 누를 때 다시 들어감
  function ensureFull() { if (FS_WANT && !isFull()) enterFull(true); }
  async function enterFull(quiet) {
    const el = document.documentElement;
    try {
      await (el.requestFullscreen || el.webkitRequestFullscreen).call(el, { navigationUI: 'hide' });
      try { await screen.orientation.lock('landscape'); } catch (e) {}
      try { if (navigator.keyboard && navigator.keyboard.lock) await navigator.keyboard.lock(['Escape']); } catch (e) {}
    } catch (e) { if (!quiet || !FS_WARNED) { FS_WARNED = true; toast('이 창에서는 전체 화면이 막혀 있어요. 링크를 새 탭에서 열어 보세요'); } }
  }
  function setFullWant(v) { FS_WANT = v; try { localStorage.setItem('whoami-full', v ? '1' : '0'); } catch (e) {}
    document.querySelectorAll('[data-full]').forEach(o => o.checked = v); }
  async function toggleFull() {
    if (isFull()) { setFullWant(false); FS_SELF = true; try { await (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) {} }
    else { setFullWant(true); await enterFull(false); }
  }
  async function toggleFullOld() {
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) { FS_SELF = true; } 
      if (document.fullscreenElement || document.webkitFullscreenElement) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else { const el = document.documentElement; await (el.requestFullscreen || el.webkitRequestFullscreen).call(el, { navigationUI: 'hide' });
        try { await screen.orientation.lock('landscape'); } catch (e) {}
        // 크롬 계열: Esc를 게임이 받도록 잠금 (Esc를 길게 누르면 전체 화면이 풀림)
        try { if (navigator.keyboard && navigator.keyboard.lock) await navigator.keyboard.lock(['Escape']); } catch (e) {} }
    } catch (e) { toast('이 창에서는 전체 화면이 막혀 있어요. 링크를 새 탭에서 열어 보세요'); }
  }
  document.addEventListener('fullscreenchange', () => {
    setTimeout(resize, 50);
    // 잠금이 안 되는 브라우저: Esc로 전체 화면이 풀리면 그 김에 멈춤 메뉴를 열어 줌
    if (!document.fullscreenElement) {
      try { navigator.keyboard && navigator.keyboard.unlock && navigator.keyboard.unlock(); } catch (e) {}
      if (FS_SELF) FS_SELF = false;
      else if (S.started && !S.paused && !S.st.ended) setPause(true);
    }
  });
  function resize() {
    DPR = Math.min(2, window.devicePixelRatio || 1);
    const r = document.getElementById('stage').getBoundingClientRect();   // 16:9 무대 크기
    CW = Math.round(r.width * DPR); CH = Math.round(r.height * DPR);
    canvas.width = CW; canvas.height = CH;
    ctx.imageSmoothingEnabled = false;
    if (S.map) updateCamera(true);
  }

  // ---------------- images ----------------
  const IMG = {};
  // 그림 받기: 순서표(prio)대로 6개씩 — 표지 → 첫 장면 → 이야기 순서대로. 게임은 첫 장면만 오면 바로 시작
  const LQ = [], LOADP = {}; let LBUSY = 0;
  function lpump() {
    while (LBUSY < 6 && LQ.length) {
      LQ.sort((a, b) => a.prio - b.prio); const j = LQ.shift(); LBUSY++;
      const im = new Image();
      im.onload = () => {   // 미리 풀어 두기(decode): 처음 그릴 때 멈칫하지 않게
        const done = () => { IMG[j.key] = im; LBUSY--; j.res(); lpump(); if (/^(bg|fx):/.test(j.key)) warmLater(im); };
        (im.decode ? im.decode().catch(() => {}) : Promise.resolve()).then(done);
      };
      im.onerror = () => { LBUSY--; j.rej(new Error('그림을 못 불러왔어요: ' + j.src)); lpump(); };
      im.src = j.src;
    }
  }
  // 받아 둔 배경을 쉬는 틈에 하나씩 GPU에 올려 둠
  const WARMQ = []; let warmT = 0;
  function warmLater(im) { WARMQ.push(im); if (!warmT) warmT = setTimeout(warmStep, 400); }
  function warmStep() {
    warmT = 0; if (!WARMQ.length) return;
    if (S.fading || S.mini || !BGFX.ok || !FXON) { warmT = setTimeout(warmStep, 600); return; }
    const go = () => { const im = WARMQ.shift(); BGFX.warm && BGFX.warm(im); if (WARMQ.length) warmT = setTimeout(warmStep, 350); };
    window.requestIdleCallback ? requestIdleCallback(go, { timeout: 1500 }) : go();
  }
  const load = (key, src, prio = 5) => LOADP[key] || (LOADP[key] = new Promise((res, rej) => { LQ.push({ key, src, prio, res, rej }); setTimeout(lpump, 0); }));

  const DIR_ROW = { down: 0, left: 1, right: 2, up: 3 };
  const DXY = { down: [0, 1], left: [-1, 0], right: [1, 0], up: [0, -1] };

  // ---------------- input ----------------
  const keys = {}, pressed = {};
  let S_resetStick = () => {};
  const KEYMAP = {
    ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
    ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
    ShiftLeft: 'run', ShiftRight: 'run', Space: 'ok', Enter: 'ok', KeyZ: 'ok', KeyN: 'note', KeyB: 'look', KeyM: 'menu', Escape: 'pause', KeyP: 'pause', Tab: 'pause',
  };
  addEventListener('keydown', e => {
    if (e.code === 'KeyF' && !e.repeat && !FXED_EARLY) { toggleFull(); return; }
    if (e.target && e.target.type === 'range') return;     // 소리 바를 방향키로 움직일 때
    const k = KEYMAP[e.code]; if (!k) return;
    e.preventDefault();
    if (!keys[k]) pressed[k] = true;
    keys[k] = true;
  });
  addEventListener('keyup', e => { const k = KEYMAP[e.code]; if (k) keys[k] = false; });
  document.querySelectorAll('[data-key]').forEach(b => {
    const k = b.dataset.key;
    const on = e => { e.preventDefault(); if (!keys[k]) pressed[k] = true; keys[k] = true; b.classList.add('on'); };
    const off = e => { e.preventDefault(); keys[k] = false; b.classList.remove('on'); };
    b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off);
    b.addEventListener('pointerleave', off); b.addEventListener('pointercancel', off);
  });
  // 원형 조이스틱 → 8방향 키 (떼지 않고 손가락을 굴려서 방향 바꾸기)
  (() => {
    const zone = $('stick-zone'), st = $('stick'), kn = $('knob'); if (!zone) return;
    let id = null, cx = 0, cy = 0; const R = 50, DEAD = 12;
    const setKey = (k, v) => { if (v && !keys[k]) pressed[k] = true; keys[k] = v; };
    const apply = (dx, dy) => {
      const d = Math.hypot(dx, dy), m = Math.min(1, R / (d || 1));
      kn.style.transform = `translate(${dx * m}px, ${dy * m}px)`;
      if (d < DEAD) { ['up', 'down', 'left', 'right'].forEach(k => setKey(k, false)); return; }
      const a = Math.atan2(dy, dx), oct = Math.round(a / (Math.PI / 4));   // 8방향
      const ix = Math.round(Math.cos(oct * Math.PI / 4)), iy = Math.round(Math.sin(oct * Math.PI / 4));
      setKey('right', ix > 0); setKey('left', ix < 0); setKey('down', iy > 0); setKey('up', iy < 0);
    };
    const home = () => { st.style.left = st.style.top = st.style.bottom = ''; st.classList.remove('on'); kn.style.transform = ''; apply(0, 0); id = null; };
    zone.addEventListener('pointerdown', e => {
      if (id !== null) return; e.preventDefault(); id = e.pointerId; try { zone.setPointerCapture(id); } catch (er) {}
      const r = zone.getBoundingClientRect(), sz = st.offsetWidth;
      cx = e.clientX; cy = e.clientY;
      st.style.left = (cx - r.left - sz / 2) + 'px'; st.style.top = (cy - r.top - sz / 2) + 'px'; st.style.bottom = 'auto';
      st.classList.add('on'); apply(0, 0);
    });
    zone.addEventListener('pointermove', e => { if (e.pointerId === id) { e.preventDefault(); apply(e.clientX - cx, e.clientY - cy); } });
    ['pointerup', 'pointercancel'].forEach(ev => zone.addEventListener(ev, e => { if (e.pointerId === id) home(); }));
    S_resetStick = home;
  })();
  ['dialog', 'card', 'notebook'].forEach(id => $(id).addEventListener('pointerdown', e => { e.preventDefault(); pressed.ok = true; }));
  const take = k => { const v = pressed[k]; pressed[k] = false; return v; };
  const setTouch = on => document.body.classList.toggle('touch', on);
  setTouch(matchMedia('(pointer: coarse)').matches);
  addEventListener('touchstart', () => setTouch(true), { passive: true });
  addEventListener('keydown', () => { if (document.body.classList.contains('touch') && !matchMedia('(pointer: coarse)').matches) setTouch(false); });

  // ---------------- maps ----------------
  const bgOf = m => IMG['bg:' + m.bg];
  const sizeOf = m => [bgOf(m).width, bgOf(m).height];
  const sideBand = m => [m.walkTop, sizeOf(m)[1] - 10];

  function enterMap(id, at, dir) {
    if (!IMG['bg:' + MAPS[id].bg]) {   // 그 장면 그림이 아직 오는 중 → 다 오면 그때 들어감 (장면 전환은 어두운 채로 기다림)
      const w = S.mapWait = mapAssets(id).then(() => { if (S.mapWait === w) S.mapWait = null; if (IMG['bg:' + MAPS[id].bg]) enterMap(id, at, dir); });
      return;
    }
    const m = MAPS[id];
    S.map = m; S.mapId = id;
    S.hero.x = at[0]; S.hero.y = at[1]; S.hero.dir = dir || S.hero.dir;
    clampHero(); if (!EDIT) snapWalkable(m, S.hero); updateCamera(true);
    $('place').textContent = m.name;
    showBanner(m.name);
    playBgm(m.bgm);
    if (EDIT) editorLoad();
    ensurePaint(S.mapId); if (FXED) fxEdLoad();
    if (MP.on) mpChip();
    if (ON_ENTER[id]) run(ON_ENTER[id]);
  }
  // 화면을 어둡게 했다가 밝히며, 중간에 fn 실행
  function fadeDo(fn) { return new Promise(res => { S.fading = { t: 0, fn, res, done: false }; }); }
  function transfer(id, at, dir) { if (!S.fading) fadeDo(() => enterMap(id, at, dir)); }

  function tileAt(m, px, py) {
    const g = m.gcell || TILE, row = m.grid[Math.floor(py / g)];
    return row ? (row[Math.floor(px / g)] || '#') : '#';
  }
  const okTile = (m, x, y) => { const c = tileAt(m, x, y); return c === '.' || c === 'D'; };
  const FW = 10, FH = 5;
  function npcBlocks(x, y) {
    const side = S.map.type === 'side';
    return nearNpcs().some(n => !n.log && (side ? Math.abs(n.x + ox(n) - x) < 60 && Math.abs(n.y + oy(n) - y) < 24
                                                   : Math.hypot(n.x - x, n.y - y) < 30 * (S.map.charScale || 1)));
  }
  // 바깥 맵 세밀 통행: m.walk (문자열 배열, '.' = 걸을 수 있음), 칸 크기 m.cell(기본 32px)
  const CELL_DEF = 16;
  // 압축된 통행 지도 풀기/묶기: '#120.200#64*5'
  function walkDecode(arr) {
    if (!arr || !arr.some(r => /\d/.test(r))) return arr;
    const out = [];
    for (const g of arr) {
      const [body, cnt] = g.split('*'); let row = '';
      body.replace(/([.#D])(\d+)/g, (_, ch, n) => { row += ch.repeat(+n); return ''; });
      for (let i = 0; i < (+cnt || 1); i++) out.push(row);
    }
    return out;
  }
  function walkEncode(rows) {
    const out = [];
    for (const row of rows) {
      const e = row.replace(/([.#D])\1*/g, m => m[0] + m.length);
      const last = out[out.length - 1];
      if (last && last[0] === e) last[1]++; else out.push([e, 1]);
    }
    return out.map(([e, n]) => e + '*' + n);
  }
  for (const m of Object.values(MAPS)) if (m.walk) m.walk = walkDecode(m.walk);
  function walkAt(m, x, y) {
    if (!m.walk) return true;
    const c = m.cell || CELL_DEF, row = m.walk[Math.floor(y / c)];
    return !!row && row[Math.max(0, Math.min(row.length - 1, Math.floor(x / c)))] === '.';   // 좌우 끝 밖은 끝 칸 기준
  }
  const SFW = 14, SFH = 6;
  function freeSide(m, x, y) {
    if (!m.walk) { const [y0, y1] = sideBand(m); return y >= y0 && y <= y1; }
    return walkAt(m, x - SFW, y - SFH) && walkAt(m, x + SFW, y - SFH) && walkAt(m, x - SFW, y + SFH) && walkAt(m, x + SFW, y + SFH);
  }
  function snapWalkable(m, h) {   // 막힌 칸에 서 있으면 가까운 걸을 수 있는 곳으로
    const ok = (x, y) => m.type === 'side' ? freeSide(m, x, y) : freeTop(m, x, y);
    if (ok(h.x, h.y)) return;
    for (let r = 8; r < 900; r += 8)
      for (let a = 0; a < 16; a++) {
        const x = h.x + Math.cos(a / 16 * Math.PI * 2) * r, y = h.y + Math.sin(a / 16 * Math.PI * 2) * r;
        if (ok(x, y)) { h.x = x; h.y = y; return; }
      }
  }
  const freeTop = (m, x, y) => okTile(m, x - FW, y - FH) && okTile(m, x + FW, y - FH) && okTile(m, x - FW, y + FH) && okTile(m, x + FW, y + FH);

  function clampHero() {
    const m = S.map, h = S.hero;
    if (m.type !== 'side') return;
    const [w] = sizeOf(m), [y0, y1] = sideBand(m);
    h.x = Math.max(2, Math.min(w - 2, h.x));
    if (!m.walk) h.y = Math.max(y0, Math.min(y1, h.y));
  }

  function updateCamera(snap) {
    const m = S.map, [w, h] = sizeOf(m);
    const [x0, y0, x1, y1] = m.view || [0, 0, w, h];
    const rw = x1 - x0, rh = y1 - y0;
    S.scale = Math.max(CW / rw, CH / rh, m.type === 'top' ? CH / (m.viewH || TOP_VIEW_TILES * TILE) : 0);
    const vw = CW / S.scale, vh = CH / S.scale;
    const focusY = m.type === 'side' ? S.hero.y - vh * 0.62 : S.hero.y - vh / 2;
    const tx = vw >= rw ? x0 + (rw - vw) / 2 : Math.max(x0, Math.min(x1 - vw, S.hero.x - vw / 2));
    const ty = vh >= rh ? y0 + (rh - vh) / 2 : Math.max(y0, Math.min(y1 - vh, focusY));
    if (snap) { S.cam.x = tx; S.cam.y = ty; }
    else { S.cam.x += (tx - S.cam.x) * 0.15; S.cam.y += (ty - S.cam.y) * 0.15; }
  }
  addEventListener('resize', resize); resize();

  // ---------------- npcs ----------------
  const ox = n => (S.off[n.id] || [0, 0])[0], oy = n => (S.off[n.id] || [0, 0])[1];
  const visibleNpcs = () => NPCS.filter(n => n.map === S.mapId && !S.st.hidden[n.id] && (!n.when || n.when(S.st)));
  const nearNpcs = () => visibleNpcs().filter(n => !n.far);
  function nearestNpc() {
    const h = S.hero, side = S.map.type === 'side';
    let best = null, bd = 1e9;
    for (const n of nearNpcs()) {
      const dx = Math.abs(n.x + ox(n) - h.x), dy = Math.abs(n.y + oy(n) - h.y);
      const ok = side ? dx < 185 && dy < 110 : Math.hypot(dx, dy) < 90 * (S.map.charScale || 1);
      if (ok && dx + dy < bd) { bd = dx + dy; best = n; }
    }
    return best;
  }

  // ================= 친구와 하기 (온라인 2인: 1P 방장 = 초록 옷, 2P 친구 = 파란 옷) =================
  //  1P·2P가 각자 자기 이야기를 따로 진행함 (각자 다른 장소에 있어도 되고, 고르기·미니 게임도 각자).
  //  같은 장소에 있으면 친구가 보이고 말을 걸 수 있음. 마지막 그리기 장면에서 만나 서로 얼굴을 그려 줌.
  const MP = { on: false, host: false, guest: false, started: false,
    other: { x: 0, y: 0, tx: 0, ty: 0, dir: 'down', moving: false, anim: 0, map: null, seen: false },
    rin: { tap: 0, hold: false, L: 0, R: 0 }, lastHold: false, sendT: 0, msT: 0, stT: 0, uiKey: '', stKey: '', dlgId: 0, goal: '', lastStep: 0 };
  const P_COL = { 1: '#5f8a3a', 2: '#3f6fb0' };
  if (DEBUG) window.MP = MP;
  // 2P 옷: 주인공 그림의 초록 멜빵바지만 파랗게 (머리·가방·셔츠는 그대로)
  const TINT = {};
  function tintSheet(img) {
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
    for (let i = 0; i < p.length; i += 4) {
      if (p[i + 3] < 10) continue;
      const r = p[i] / 255, g = p[i + 1] / 255, b = p[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn + 1e-6;
      let h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4; h *= 60; if (h < 0) h += 360;
      const s = dd / (mx + 1e-6), v = mx;
      const w = Math.min(1, Math.max(0, (h - 33) / 3)) * Math.min(1, Math.max(0, (64 - h) / 4)) * Math.min(1, Math.max(0, (s - 0.12) / 0.06)) * Math.min(1, Math.max(0, (0.8 - v) / 0.08));
      if (w <= 0) continue;
      const S2 = Math.min(1, s * 1.25), V2 = Math.min(1, v * 0.92), H2 = 212;
      const C = V2 * S2, X = C * (1 - Math.abs((H2 / 60) % 2 - 1)), m = V2 - C;   // 212° → (0, X, C)
      const nr = m, ng = X + m, nb = C + m;
      p[i] = (r * (1 - w) + nr * w) * 255; p[i + 1] = (g * (1 - w) + ng * w) * 255; p[i + 2] = (b * (1 - w) + nb * w) * 255;
    }
    x.putImageData(d, 0, 0); return c;
  }
  const meSheet = () => { const key = LOOKS[S.look].char, im = IMG['char:' + key]; return MP.guest || MP.side === 2 ? (TINT[key] || (TINT[key] = tintSheet(im))) : im; };
  const otherSheet = () => { const key = LOOKS[MP.other.look && LOOKS[MP.other.look] ? MP.other.look : S.look].char, im = IMG['char:' + key]; if (!im) return null; return MP.host ? (TINT[key] || (TINT[key] = tintSheet(im))) : im; };
  function drawOther(sx, sy, k) {
    const o = MP.other, sheet = otherSheet(); if (!sheet) return;
    const fr = o.moving ? PATTERN[Math.floor(o.anim) % 4] : 1, fw = sheet.width / 3, fh = sheet.height / 4;
    shadow(sx, sy, 22 * k, 8 * k);
    const dw = 96 * k, dh = 96 * k * fh / fw;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sheet, fr * fw, DIR_ROW[o.dir] * fh, fw, fh, Math.round(sx - dw / 2), Math.round(sy - dh + 2 * k), Math.round(dw), Math.round(dh));
    ctx.imageSmoothingEnabled = false;
  }
  function emoBubble(e, x, y, k) {
    if (!e) return; const a = Math.min(1, (e.until - S.t) * 2), f = Math.max(20, 30 * k);
    ctx.save(); ctx.globalAlpha = a; ctx.font = `${f}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const yy = y - Math.sin(Math.min(1, (2.6 - (e.until - S.t)) * 4) * Math.PI / 2) * 6 * k;
    ctx.fillStyle = '#fffaf0'; ctx.strokeStyle = 'rgba(107,70,48,0.5)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, yy, f * 0.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillText(e.e, x, yy + 1); ctx.restore();
  }
  function pTag(x, y, n, k) {   // 머리 위 '1P' '2P' 표
    const t = n + 'P', f = Math.max(11, Math.round(13 * k / (S.map.type === 'side' ? SIDE_CHAR : TOP_CHAR) * 0.9));
    ctx.save(); ctx.font = `700 ${f}px "Gowun Dodum", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const w = ctx.measureText(t).width + f * 0.9, h = f * 1.5;
    ctx.fillStyle = P_COL[n]; ctx.globalAlpha = 0.92; ctx.beginPath(); ctx.roundRect(x - w / 2, y - h, w, h, h / 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 4, y - 1); ctx.lineTo(x + 4, y - 1); ctx.lineTo(x, y + 5); ctx.fill();
    ctx.globalAlpha = 1; ctx.fillStyle = '#fffaf0'; ctx.fillText(t, x, y - h / 2 + 1); ctx.restore();
  }
  const noFace = st => { const o = Object.assign({}, st); delete o.face; delete o.faces; return o; };
  const miniSnap = M => { const o = {}; for (const k in M) if (typeof M[k] !== 'function') o[k] = M[k]; return o; };

  function mpUpdate(dt) {
    const o = MP.other;
    if (o.seen) {
      if (Math.hypot(o.tx - o.x, o.ty - o.y) > 260) { o.x = o.tx; o.y = o.ty; }
      o.x += (o.tx - o.x) * Math.min(1, dt * 12); o.y += (o.ty - o.y) * Math.min(1, dt * 12);
      o.anim = o.moving ? o.anim + dt * 7 : 0;
    }
    MP.sendT -= dt;
    if (MP.sendT <= 0) { MP.sendT = 1 / 12; const h = S.hero; NET.send('pos', { x: Math.round(h.x), y: Math.round(h.y), dir: h.dir, moving: h.moving, map: S.mapId, look: S.look, step: S.st.step }); }
    if (S.mini && S.mini.mp && !S.mini.remote) { MP.msT -= dt; if (MP.msT <= 0) { MP.msT = 1 / 20; NET.send('ms', miniSnap(S.mini)); } }
    if (MP.emo) for (const w of ['me', 'other']) if (MP.emo[w] && S.t > MP.emo[w].until) MP.emo[w] = null;
  }
  // 칩: 친구가 지금 어디에 있는지
  function mpChip() {
    const me = MP.host ? 1 : 2, o = MP.other, m = o.map && MAPS[o.map];
    const where = !MP.on ? '' : !m ? ' · 친구를 기다리는 중' : o.map === S.mapId ? ' · 친구가 여기 있어요' : ` · ${me === 1 ? 2 : 1}P는 <span class="w">${m.name}</span>에`;
    const html = `<b style="background:${P_COL[me]}">${me}P</b> 친구와 함께${where}`;
    if ($('mp-chip').innerHTML !== html) $('mp-chip').innerHTML = html;
  }
  NET.on('pos', d => { const o = MP.other, moved = o.map !== d.map; o.tx = d.x; o.ty = d.y; o.dir = d.dir; o.moving = d.moving; o.map = d.map; o.look = d.look; o.step = d.step;
    if (!o.seen || moved) { o.x = d.x; o.y = d.y; o.seen = true; } if (moved && MP.started) mpChip(); });
  NET.on('full', () => { mpStatus('그 방에는 이미 친구가 있어요.', true); NET.leave(); });
  NET.on('start', () => { if (NET.role === 'guest') mpGuestBegin(); });
  NET.on('close', () => {
    if (MP.onFace) { const f = MP.onFace; MP.onFace = null; f(null); }
    if (MP.onReady) { const f = MP.onReady; MP.onReady = null; f('solo'); }
    if (MP.callRes) MP.callRes(false); if (MP.call) { MP.call = null; $('call').hidden = true; }
    if (S.mini && S.mini.remote) { $('mini').hidden = true; S.mini = null; }
    if (S.mini && S.mini.mp) S.mini.mp = false;
    if (MP.started && !VS.on) { toast(`${MP.host ? 2 : 1}P 친구와 연결이 끊겼어요. 혼자 계속해요`); MP.on = false; MP.other.seen = false; $('mp-chip').hidden = true; }
    else if (VS.on) { vsShow('<h2>친구와 연결이 끊겼어요</h2><p>처음 화면으로 돌아가요…</p>'); setTimeout(() => location.reload(), 2500); }
    else if (T.panel === 'host') { mpStatus('친구가 나갔어요. 다시 기다리는 중…'); NET.leave(); mpHost(); }
    else if (T.panel === 'join') mpStatus('연결이 끊겼어요.', true);
  });

  // ---- 시작 화면: 새 게임 → 혼자 / 친구와 → 방 만들기·들어가기 ----
  function mpPanel(kind, html, btns) {
    const el = $('tpanel');
    T.panel = kind; T.sel = 0; el.classList.remove('wide');
    el.innerHTML = html;
    const row = document.createElement('div'); row.className = btns.length === 2 ? 'row' : 'col';
    btns.forEach(([t, act, id]) => { const b = document.createElement('button'); b.className = 'pbtn paper'; b.textContent = t; b.dataset.a = act; if (id) b.id = id;
      b.onclick = e => { e.stopPropagation(); tPanelAct(act); }; b.onpointerenter = () => { T.sel = tBtns().indexOf(b); tMark(); }; row.append(b); });
    el.append(row); el.hidden = false; $('tmenu').hidden = true; tMark(); playSfx('click', 0.35);
  }
  const mpStatus = (t, err) => { const s = $('mp-status'); if (s) { s.textContent = t; s.classList.toggle('err', !!err); } };
  function mpMode() {
    mpPanel('mode', '<h2>새 게임</h2><p class="q">누구와 함께 할까요?</p>',
      [['혼자 하기', 'mp:solo'], ['친구와 하기 (온라인)', 'mp:net'], ['돌아가기', 'back']]);
  }
  function mpNet() {
    NET.leave();
    mpPanel('net', '<h2>친구와 하기</h2><p class="q">한 명이 <b>방을 만들고</b>, 친구가 <b>방 코드</b>를 넣어 들어와요.<br><small>방을 만든 사람이 <b style="color:#5f8a3a">1P (초록 옷)</b>, 들어온 친구가 <b style="color:#3f6fb0">2P (파란 옷)</b></small></p>',
      [['방 만들기', 'mp:host'], ['방 들어가기', 'mp:join'], ['돌아가기', 'mp:mode']]);
  }
  async function mpHost() {
    mpPanel('host', '<h2>방 만들기</h2><p class="q">친구에게 이 코드를 알려 주세요</p><div class="mp-code" id="mp-code">····</div><p class="mp-status" id="mp-status">방을 만드는 중…</p>',
      [['이야기 같이 하기', 'mp:go', 'mp-go'], ['미니 게임 대결', 'mp:vs', 'mp-vs'], ['나가기', 'mp:net']]);
    $('mp-go').disabled = true; $('mp-vs').disabled = true;
    try {
      const code = await NET.host();
      if (T.panel !== 'host') return;
      $('mp-code').textContent = code; mpStatus('친구를 기다리는 중…');
    } catch (e) { mpStatus(e.message, true); }
  }
  NET.on('open', () => {
    if (T.panel === 'host') { mpStatus('2P 친구가 들어왔어요! 무엇을 할까요?'); $('mp-go').disabled = false; $('mp-vs').disabled = false; T.sel = 0; tMark(); playSfx('chime', 0.5); }
    if (T.panel === 'join') { mpStatus('연결됐어요! 1P가 시작하기를 기다리는 중…'); playSfx('chime', 0.5); }
  });
  function mpJoin() {
    NET.leave();
    mpPanel('join', '<h2>방 들어가기</h2><p class="q">친구가 알려 준 방 코드 4자리</p><input id="mp-in" class="mp-in" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="0000"><p class="mp-status" id="mp-status"></p>',
      [['들어가기', 'mp:joingo', 'mp-joingo'], ['돌아가기', 'mp:net']]);
    const inp = $('mp-in');
    inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 4); };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') tPanelAct('mp:joingo'); if (e.key === 'Escape') tPanelAct('mp:net'); };
    inp.onclick = e => e.stopPropagation();
    setTimeout(() => inp.focus(), 50);
  }
  async function mpJoinGo() {
    const code = ($('mp-in') || {}).value || '';
    if (!/^\d{4}$/.test(code)) return mpStatus('숫자 4자리를 넣어 주세요.', true);
    if (NET.connected) return;
    $('mp-joingo').disabled = true; mpStatus('연결하는 중…');
    try { await NET.join(code); }
    catch (e) { NET.leave(); mpStatus(e.message, true); const b = $('mp-joingo'); if (b) b.disabled = false; }
  }
  function mpAct(a) {
    if (a === 'mp:mode') { NET.leave(); return mpMode(); }
    if (a === 'mp:solo') { if (!$('btn-continue').disabled) tPanel('new'); else begin(false); return; }
    if (a === 'mp:net') return mpNet();
    if (a === 'mp:host') return mpHost();
    if (a === 'mp:join') return mpJoin();
    if (a === 'mp:joingo') return mpJoinGo();
    if (a === 'mp:vs') {
      if (!NET.connected) return;
      MP.host = true; NET.send('vs', {}); if (ALLDONE) vsBegin(); else ALL.then(vsBegin); return;
    }
    if (a === 'mp:go') {
      if (!NET.connected) return;
      Object.assign(MP, { on: true, host: true, guest: false, started: true });
      NET.send('start', {}); preTint();
      $('mp-chip').hidden = false; mpChip();
      begin(false);
    }
  }
  function preTint() {   // 2P 옷 색을 미리 만들어 둠 (장면이 바뀔 때 멈칫하지 않게)
    const keys = [...new Set(Object.values(LOOKS).map(l => l.char))];
    const step = () => { const key = keys.shift(); if (!key) return; const im = IMG['char:' + key]; if (im && !TINT[key]) TINT[key] = tintSheet(im); setTimeout(step, 120); };
    setTimeout(step, 300);
  }
  function mpGuestBegin() {
    preTint();
    Object.assign(MP, { on: true, host: false, guest: true, started: true });
    $('tpanel').hidden = true;
    $('mp-chip').hidden = false; mpChip();
    begin(false);   // 2P도 자기 이야기를 처음부터 (1P와 따로 진행)
  }



  // ---- 서로 얼굴 그려 주기: 1P는 2P의 봉투에, 2P는 1P의 봉투에 그림 → 마지막에 서로 받은 얼굴 ----
  const mpWait = t => { const w = $('mp-wait'); w.textContent = t || ''; w.hidden = !t; };
  //  각자 이야기를 하다가 먼저 그리기 장면에 온 사람이 친구를 기다림 (기다리기 싫으면 혼자 그릴 수도 있음)
  async function mpDrawFaces() {
    if (!MP.on || MP.friendSolo) return startDraw();
    const me = myP(), other = me === 1 ? 2 : 1;
    NET.send('drawReady', {});
    if (!MP.friendReady) {
      const r = await new Promise(res => {
        MP.onReady = res;
        const w = $('mp-wait'); w.hidden = false;
        w.innerHTML = `<b>${other}P 친구를 기다리는 중…</b><br><small>${MP.other.map && MAPS[MP.other.map] ? `친구는 지금 <b>${MAPS[MP.other.map].name}</b>에 있어요.<br>` : ''}친구도 여기까지 오면 서로의 종이봉투에 얼굴을 그려 줘요.</small><br><button class="pbtn paper" id="mp-solo">혼자 먼저 그리기</button>`;
        $('mp-solo').onclick = e => { e.stopPropagation(); if (MP.onReady) { MP.onReady = null; res('solo'); } };
      });
      mpWait('');
      if (r === 'solo') { NET.send('drawSolo', {}); return startDraw(); }
    }
    playSfx('chime', 0.5);
    const mine = await startDraw({ friend: true, title: `친구(${other}P)의 종이봉투에 얼굴을 그려 주세요`, sub: '다 그리면 친구에게 선물로 가요. 삐뚤어져도 괜찮아요!', color: P_COL[other] });
    NET.send('face', mine || '');
    if (MP.gotFace === undefined && MP.on) mpWait(`${other}P 친구가 다 그릴 때까지 기다리는 중…`);
    const theirs = MP.gotFace !== undefined ? MP.gotFace : await new Promise(r => { MP.onFace = r; });
    mpWait('');
    MP.faces = { [me]: theirs || null, [other]: mine || null };
    S.st.face = theirs || null;
    return theirs || null;
  }
  NET.on('drawReady', () => { MP.friendReady = true; if (MP.onReady) { const f = MP.onReady; MP.onReady = null; f('both'); } });
  NET.on('drawSolo', () => { MP.friendSolo = true; if (MP.onReady) { const f = MP.onReady; MP.onReady = null; f('solo'); } });
  NET.on('face', url => { MP.gotFace = url || ''; if (MP.onFace) { const f = MP.onFace; MP.onFace = null; f(url || null); } });
  NET.on('endTitle', t => { MP.friendTitle = t; if (!$('record').hidden) renderTitles(); if (!$('ending').hidden) endCaptions(); });

  // ---- 미니 게임은 둘이 같이: 시작하는 사람이 친구를 부름 → 친구 화면에 '친구가 불러요!' 외침 ----
  let CALLID = 0;
  function mpCall(type, opt) {
    return new Promise(res => {
      const id = ++CALLID, other = myP() === 1 ? 2 : 1, I = MINI_INFO[type];
      let left = 15, iv = null;
      const end = ok => { if (MP.callRes !== fin) return; MP.callRes = null; clearInterval(iv); mpWait(''); if (!ok) NET.send('callEnd', { id }); res(ok); };
      const fin = ok => end(ok);
      MP.callRes = fin; MP.callId = id;
      NET.send('call', { id, type, opt, title: opt.title || I.title, map: S.mapId, x: S.hero.x });
      const draw = () => {
        const w = $('mp-wait'); w.hidden = false;
        w.innerHTML = `<b>📣 ${other}P 친구를 불렀어요!</b><br><small>'${opt.title || I.title}' 같이 하자고 외쳤어요<br>친구가 오면 둘이 함께 해요 · ${left}초</small><br><button class="pbtn paper" id="mp-solo">혼자 할게요</button>`;
        $('mp-solo').onclick = e => { e.stopPropagation(); fin(false); };
      };
      draw(); playSfx('chime', 0.4);
      iv = setInterval(() => { left--; if (left <= 0) fin(false); else if (MP.callRes === fin) draw(); }, 1000);
    });
  }
  NET.on('callYes', d => { if (MP.callRes && d.id === MP.callId) { toast(`${myP() === 1 ? 2 : 1}P 친구가 왔어요! 같이 해요`); MP.callRes(true); } });
  NET.on('callNo', d => { if (MP.callRes && d.id === MP.callId) { toast('친구가 지금은 바빠요. 혼자 해 볼까요?'); MP.callRes(false); } });
  // 친구 쪽: 외침 효과
  NET.on('call', d => {
    if (!MP.on) return;
    if (S.mini || S.drawing || S.overlay || !$('ending').hidden) { NET.send('callNo', { id: d.id }); return; }
    const me = S.mapId, ri = id => ROUTE.indexOf(id);
    const side = d.map === me ? (d.x < S.hero.x ? 'l' : 'r') : (ri(d.map) < ri(me) ? 'l' : 'r');
    const el = $('call'), other = myP() === 1 ? 2 : 1, place = MAPS[d.map] ? MAPS[d.map].name : '';
    el.className = side; el.dataset.id = d.id; el.style.setProperty('--pc', P_COL[other]);
    el.querySelector('.who').textContent = `${other}P 친구가 불러요!`;
    el.querySelector('.what').textContent = `${d.map === me ? '바로 옆' : place}에서 '${d.title}' 같이 하재요`;
    el.hidden = false; el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
    MP.call = d; playSfx('chime', 0.55); setTimeout(() => playSfx('click', 0.4), 180);
    clearTimeout(MP.callT); MP.callT = setTimeout(() => callAnswer(false, true), 15000);
  });
  NET.on('callEnd', d => { if (MP.call && MP.call.id === d.id) { $('call').hidden = true; MP.call = null; } });
  function callAnswer(yes, quiet) {
    const d = MP.call; if (!d) return;
    MP.call = null; $('call').hidden = true; clearTimeout(MP.callT);
    if (yes && (S.mini || S.drawing || S.overlay)) yes = false;
    NET.send(yes ? 'callYes' : 'callNo', { id: d.id });
    if (!yes) return;
    const I = MINI_INFO[d.type];
    $('mini-title').textContent = d.title || I.title; $('mini-hint').innerHTML = I.mp;
    $('mini').hidden = false; for (const k in pressed) pressed[k] = false;
    S.mini = { type: d.type, opt: d.opt || {}, t: 0, g: 0, done: null, doneT: 0, pops: [], remote: true, mp: true };
  }
  $('call-yes').onclick = e => { e.stopPropagation(); callAnswer(true); };
  $('call-no').onclick = e => { e.stopPropagation(); callAnswer(false); };
  function remoteMini() {   // 친구 미니 게임을 같이 할 때: 누른 것만 보내고, 그림은 친구가 보낸 상태로
    if (MP.call) { MP.call = null; $('call').hidden = true; }
    const tap = take('ok'), L = take('left'), R = take('right'), hold = !!keys.ok;
    if (tap || L || R || hold !== MP.lastHold) NET.send('in', { tap, L, R, hold });
    MP.lastHold = hold;
    drawMini();
  }
  NET.on('ms', m => { if (S.mini && S.mini.remote) Object.assign(S.mini, m, { remote: true }); });
  NET.on('in', d => { const M = S.mini; if (!M || !M.mp || M.remote) return; const r = MP.rin; if (d.tap) r.tap++; if (d.L) r.L++; if (d.R) r.R++; r.hold = !!d.hold; });
  NET.on('mend', d => { if (!S.mini || !S.mini.remote) return; setTimeout(() => { if (S.mini && S.mini.remote) { $('mini').hidden = true; S.mini = null; keys.ok = false; toast(`같이 해서 '${d.title}' 성공! 고마워요 💛`); } }, 300); });
  // ---- 친구에게 말 걸기 (같은 장소에 있을 때 Space) ----
  const EMO = ['👋', '🤝', '🔍', '🌈'];
  function nearFriend() {
    const o = MP.other, h = S.hero;
    if (!MP.on || !o.seen || o.map !== S.mapId) return false;
    const dx = Math.abs(o.x - h.x), dy = Math.abs(o.y - h.y);
    return S.map.type === 'side' ? dx < 150 && dy < 90 : Math.hypot(dx, dy) < 90 * (S.map.charScale || 1);
  }
  async function friendTalk(G) {
    const other = myP() === 1 ? 2 : 1, key = 'friend_' + S.mapId, first = !S.st.flags[key];
    S.st.flags[key] = true;   // 칭호에는 장소마다 한 번만 쌓임
    const opts = [{ t: '👋 손을 크게 흔든다', tr: '활발' }, { t: '🤝 "우리 같이 가자!"', tr: '다정' }, { t: '🔍 "저기엔 뭐가 있을까?"', tr: '호기심' }, { t: '🌈 "우리 모험가 놀이 하자!"', tr: '상상' }]
      .map(o => first ? o : { t: o.t });
    const k = await G.choose({ t: `${other}P 친구가 옆에 있어요. 뭐라고 할까요?` }, opts);
    NET.send('emote', k); MP.emo = MP.emo || {}; MP.emo.me = { e: EMO[k], until: S.t + 2.6 };
    await G.say([[{ t: '저는 친구에게 손을 크게 흔들었습니다. 친구도 저를 보고 웃었습니다.' }],
      [{ t: '"우리 같이 가자!" 친구가 고개를 끄덕였습니다. 혼자 걷던 길이 조금 덜 넓어 보였습니다.' }],
      [{ t: '"저기엔 뭐가 있을까?" 친구와 저는 같은 곳을 바라보았습니다.' }],
      [{ t: '"우리 모험가 놀이 하자!" 오늘 걷는 길이 커다란 모험 지도처럼 느껴졌습니다.' }]][k]);
  }
  const EMO_TXT = ['손을 크게 흔들어요', '"우리 같이 가자!" 해요', '"저기엔 뭐가 있을까?" 물어요', '"우리 모험가 놀이 하자!" 해요'];
  NET.on('emote', k => { if (!MP.on) return; MP.emo = MP.emo || {}; MP.emo.other = { e: EMO[k] || '💬', until: S.t + 2.6 };
    toast(`${MP.host ? 2 : 1}P 친구가 ${EMO_TXT[k] || '말을 걸어요'} ${EMO[k] || ''}`); playSfx('click', 0.35); });

  // ---- 미니 게임 대결: 네 판을 각자 화면에서 동시에 하고 점수 비교 ----
  const VS_ROUNDS = [
    { type: 'courage', name: '용기 버티기' },
    { type: 'greet', name: '인사 타이밍', opt: { sprite: 'lady', who: '채소가게 아주머니' } },
    { type: 'blow', name: '감자 호호 불기' },
    { type: 'lift', name: '통나무 영차' },
  ];
  let MINION_FORCE = false;
  const VS = { on: false, i: 0, res: {}, wins: { 1: 0, 2: 0 } };
  function vsShow(html, btns) {
    const el = $('vs'); el.hidden = false; $('vs-box').hidden = false;
    $('vs-box').innerHTML = html;
    if (btns) { const row = document.createElement('div'); row.className = 'row';
      btns.forEach(([t, f]) => { const b = document.createElement('button'); b.className = 'pbtn paper'; b.textContent = t; b.onclick = f; row.append(b); }); $('vs-box').append(row); }
  }
  const vsStars = n => '★'.repeat(n) + '☆'.repeat(3 - n);
  function vsBegin() {
    if (NET.role === "guest") preTint();
    Object.assign(VS, { on: true, i: 0, res: {}, wins: { 1: 0, 2: 0 } });
    MP.side = MP.host ? 1 : 2;
    S.look = START.look; MINION_FORCE = true;
    $('title').hidden = true; S.started = true; S.vs = true; if (AC) AC.resume();
    vsShow('<h2>미니 게임 대결!</h2><p>네 판 동안 누가 더 잘하나 겨뤄요.<br>각자 자기 화면에서 동시에 해요.</p>');
    if (MP.host) setTimeout(() => vsRound(0), 2200);
  }
  function vsRound(i) { if (MP.host) NET.send('vsround', i); vsPlay(i); }
  async function vsPlay(i) {
    VS.i = i; const R = VS_ROUNDS[i];
    for (const n of [3, 2, 1]) { vsShow(`<div class="vs-r">${i + 1} / ${VS_ROUNDS.length} 판</div><h2>${R.name}</h2><div class="vs-cd">${n}</div>`); playSfx('click', 0.4); await new Promise(r => setTimeout(r, 650)); }
    $('vs-box').hidden = true;   // 미니 게임 동안에도 뒤에 표지 그림은 그대로
    const r = await startMini(R.type, R.opt || {});
    $('vs-box').hidden = false;
    const score = MP.lastScore || 0, stars = { great: 3, good: 2, soft: 1 }[r] || 1;
    vsShow(`<h2>${R.name}</h2><p>친구를 기다리는 중…</p>`);
    const me = { i, stars, score };
    if (MP.host) { VS.res[i] = VS.res[i] || {}; VS.res[i][1] = me; vsCheck(i); } else NET.send('vsres', me);
  }
  function vsCheck(i) {
    const r = VS.res[i]; if (!r || !r[1] || !r[2]) return;
    NET.send('vsshow', { i, r }); vsResult(i, r);
  }
  function vsResult(i, r) {
    const a = r[1], b = r[2], w = a.score === b.score ? 0 : a.score > b.score ? 1 : 2;
    if (w) VS.wins[w]++;
    const me = MP.side, txt = w === 0 ? '비겼어요!' : w === me ? '이겼어요!' : '아쉬워요!';
    vsShow(`<div class="vs-r">${i + 1} / ${VS_ROUNDS.length} 판 결과</div><h2>${txt}</h2>
      <div class="vs-score"><div class="p1"><b>1P</b><span>${vsStars(a.stars)}</span><small>${a.score}점</small></div><div class="vs-mid">${VS.wins[1]} : ${VS.wins[2]}</div><div class="p2"><b>2P</b><span>${vsStars(b.stars)}</span><small>${b.score}점</small></div></div>`);
    playSfx(w === me ? 'chime' : 'page', 0.5);
    if (MP.host) setTimeout(() => (i + 1 < VS_ROUNDS.length ? vsRound(i + 1) : vsFinal()), 3200);
  }
  function vsFinal() {
    if (MP.host) NET.send('vsfinal', VS.wins);
    const w = VS.wins[1] === VS.wins[2] ? 0 : VS.wins[1] > VS.wins[2] ? 1 : 2, me = MP.side;
    if (w === me) burst(true);
    vsShow(`<h2>${w === 0 ? '무승부! 둘 다 최고' : (w === me ? '내가 이겼어요!' : '친구가 이겼어요!')}</h2>
      <div class="vs-score big"><div class="p1"><b>1P</b><span>${VS.wins[1]}</span></div><div class="vs-mid">:</div><div class="p2"><b>2P</b><span>${VS.wins[2]}</span></div></div>
      <p>${w === 0 ? '사이좋게 똑같이 이겼어요.' : (w === 1 ? '1P(초록 옷)' : '2P(파란 옷)') + '의 승리!'}</p>`,
      MP.host ? [['한 번 더', () => { NET.send('vsagain'); vsBegin(); }], ['처음 화면으로', () => { NET.leave(); location.reload(); }]]
              : [['처음 화면으로', () => { NET.leave(); location.reload(); }]]);
  }
  NET.on('vs', () => { if (NET.role === 'guest') { const go = () => vsBegin(); if (ALLDONE) go(); else ALL.then(go); } });
  NET.on('vsround', i => { if (NET.role === 'guest') vsPlay(i); });
  NET.on('vsres', me => { if (!MP.host || !VS.on) return; VS.res[me.i] = VS.res[me.i] || {}; VS.res[me.i][2] = me; vsCheck(me.i); });
  NET.on('vsshow', d => { if (NET.role === 'guest') vsResult(d.i, d.r); });
  NET.on('vsfinal', w => { if (NET.role === 'guest') { VS.wins = w; vsFinal(); } });
  NET.on('vsagain', () => { if (NET.role === 'guest') vsBegin(); });

  // ---------------- script api (G) ----------------
  function run(fn) {
    S.busy++;
    return Promise.resolve().then(() => fn(G)).catch(e => console.error(e)).finally(() => { S.busy--; });
  }
  const G = {
    get st() { return S.st; },
    // 고르기: 대사창 아래에 보기를 보여 주고, 고른 번호를 돌려줌 (고른 성격은 '오늘의 나' 칭호에 쌓임)
    choose: (line, opts) => new Promise(res => {
      const d = { lines: [Object.assign({}, line, { opts: opts.map(o => o.t) })], i: 0, shown: 0, sel: 0, id: ++MP.dlgId, mp: false, picks: { 1: null, 2: null } };
      const addTr = (key, k) => { const tr = opts[k] && opts[k].tr, T = S.st[key] = S.st[key] || {}; if (tr) T[tr] = (T[tr] || 0) + 1; };
      const finish = () => {
        S.dialog = null; renderDialog(); playSfx('chime', 0.35);
        const k1 = d.picks[1], k2 = d.picks[2];
        addTr('traits', k1); (S.st.picks = S.st.picks || []).push(k1);
        MP.lastPick2 = null; MP.lastOpts = opts.map(o => o.t);
        if (d.mp && k2 !== null) { addTr('traits2', k2); MP.lastPick2 = k2; }
        res(k1);
      };
      // 친구와 하기: 1P·2P가 각자 고르고, 둘 다 고르면 넘어감 (고른 대로 각자 다른 아이가 됨)
      d.choose = (k, who = 1) => {
        if (S.dialog !== d || d.picks[who] !== null) return;
        d.picks[who] = k; playSfx('click', 0.3);
        if (!d.mp || !MP.on || (d.picks[1] !== null && d.picks[2] !== null)) finish();
        else renderDialog();
      };
      d.release = () => { if (S.dialog === d && d.picks[1] !== null) finish(); };
      S.dialog = d; renderDialog();
    }),
    // 고른 보기에 따른 대답: 1P 것을 먼저, 친구와 하기라면 2P가 고른 것도 이어서
    react: async (arr, k) => {
      await G.say(arr[k]);
      const k2 = MP.lastPick2;
      if (MP.on && k2 !== null && k2 !== undefined) {
        MP.lastPick2 = null;
        if (k2 === k) return G.say([{ t: '2P 친구도 같은 생각이었는지 고개를 끄덕였습니다.' }]);
        const as2 = arr[k2].map(l => l.face !== undefined && l.name === undefined ? { t: l.t, name: '2P 친구' } : l);
        await G.say([{ t: `그때 2P 친구가 나섰습니다. ${MP.lastOpts ? '— ' + MP.lastOpts[k2] : ''}` }, ...as2]);
      }
    },
    say: lines => new Promise(res => { S.dialog = { lines, i: 0, shown: 0, then: res, id: ++MP.dlgId }; renderDialog(); }),
    goal: t => setGoal(t),
    setStep: n => { if (n > S.st.step && S.started) { playSfx('chime', 0.6); burst(true); } S.st.step = n; updateProgress(); save(); },
    look: k => { if ((S.look === 'bag') !== (k === 'bag') && S.started) playSfx('bag', 0.5); S.look = k; },
    note: i => { if (!S.st.notes.includes(i)) S.st.notes.push(i); save(); return openNotebook(i); },
    notebook: () => openNotebook(null),
    showNotebookButton: () => { if ($('btn-note').hidden) { $('btn-note').hidden = false; $('btn-note').classList.add('pulse'); tutNote(); } },
    drawFace: () => MP.on ? mpDrawFaces() : startDraw(),
    card: (img, text, src) => (src || IMG['card:' + img] ? Promise.resolve() : (LOADP['card:' + img] || Promise.resolve()).catch(() => {})).then(() => new Promise(res => {
      if (MP.on && img === 'draw_face' && MP.faces) text = '친구가 제 종이봉투에 눈을 그리고, 코를 그리고, 입을 그려 주었습니다. 저도 친구의 봉투에 얼굴을 그려 주었습니다.';
      $('card-img').src = src || `assets/cards/${img}.webp`; $('card-text').textContent = text;
      try { const sn = JSON.parse(localStorage.getItem('whoami-seen') || '{}'); sn[img] = text; localStorage.setItem('whoami-seen', JSON.stringify(sn)); } catch (e) {}
      $('card-img').classList.toggle('clear', !!src || CARD_PNG.includes(img));
      $('card').hidden = false; S.overlay = { el: $('card'), res, info: { kind: 'card', img, text, src: MP.on && MP.faces && img === 'draw_face' ? 'mine' : src || null } };
      playSfx('page', 0.45);
    })),
    tint: mode => { S.st.tint = mode; save(); },
    fade: fn => fadeDo(fn),
    hide: id => { S.st.hidden[id] = true; if (id === 'puppy') S.st.flags.puppyGone = true; },
    npc: id => NPCS.find(n => n.id === id),
    npcMove: (id, dx, dy, sec) => new Promise(res => { if (dx) S.npcDir[id] = dx > 0 ? 'right' : 'left'; S.anims.push({ id, dx, dy, sec, t: 0, res }); }),
    toast: t => toast(t),
    sfx: (name, vol) => playSfx(name, vol),
    mini: (type, opt) => startMini(type, opt || {}),
    wait: sec => new Promise(res => setTimeout(res, sec * 1000)),
    ending: () => showEnding(),
  };
  S.anims = [];
  if (DEBUG) { window.G = G; window.DBG = { enterMap: (...a) => enterMap(...a), visibleNpcs: () => visibleNpcs(), run: f => run(f), npcPos: n => npcPos ? npcPos(n) : null }; }   // 테스트용

  // ---------------- dialog ----------------
  function renderDialog() {
    const d = S.dialog;
    document.body.classList.toggle('talking', !!d || !!S.overlay);
    if (!d) { $('dialog').hidden = true; return; }
    const line = d.lines[d.i];
    $('dialog').hidden = false;
    const hasFace = line.face !== undefined && line.face !== null;
    $('dlg-face').hidden = !hasFace;
    if (hasFace) {
      $('dlg-face').style.backgroundImage = `url(${IMG['face:' + LOOKS[S.look].face].src})`;
      $('dlg-face').style.backgroundPosition = `${(line.face % 4) * 100 / 3}% ${Math.floor(line.face / 4) * 100}%`;
    }
    const name = line.name !== undefined ? line.name : (hasFace ? '나' : '');
    $('dlg-name').textContent = name; $('dlg-name').hidden = !name;
    $('dialog').classList.toggle('narration', !name);
    $('dlg-text').textContent = line.t.slice(0, Math.floor(d.shown));
    $('dialog').classList.toggle('done', d.shown >= line.t.length);
    const box = $('dlg-opts'), showOpts = !!line.opts && d.shown >= line.t.length;
    $('dialog').classList.toggle('choosing', !!line.opts);
    box.hidden = !showOpts;
    if (showOpts) {
      if (box.dataset.id !== String(d.id)) {
        box.dataset.id = d.id; box.innerHTML = '';
        line.opts.forEach((t, k) => { const b = document.createElement('button'); b.className = 'opt'; b.textContent = t;
          b.onpointerdown = e => { e.stopPropagation(); };
          b.onclick = e => { e.stopPropagation(); pickOpt(k); };
          b.onpointerenter = () => { if (S.dialog === d && (d.remote ? d.myPick === undefined : !d.picks || d.picks[1] === null)) { d.sel = k; renderDialog(); } };
          box.appendChild(b); });
      }
      const mine = d.remote ? d.myPick : d.picks && d.picks[1];
      [...box.querySelectorAll('.opt')].forEach((b, k) => { b.classList.toggle('on', k === (mine ?? d.sel ?? 0)); b.classList.toggle('picked', mine !== null && mine !== undefined && k === mine); });
      let st = box.querySelector('.st');
      const waitOther = (d.mp || d.remote) && (d.remote ? d.myPick !== undefined && !(d.picked && d.picked[0]) : d.picks && d.picks[1] !== null && d.picks[2] === null);
      const otherDone = (d.mp || d.remote) && (d.remote ? d.picked && d.picked[0] : d.picks && d.picks[2] !== null);
      const txt = !(d.mp || d.remote) ? '' : waitOther ? '친구가 고르는 중…' : otherDone && (d.remote ? d.myPick === undefined : d.picks[1] === null) ? '친구는 다 골랐어요! 나도 골라 보세요' : '각자 마음대로 골라요 · 고른 대로 서로 다른 아이가 돼요';
      if (txt) { if (!st) { st = document.createElement('div'); st.className = 'st'; box.appendChild(st); } st.textContent = txt; } else if (st) st.remove();
    } else box.dataset.id = '';
  }
  function pickOpt(k) {
    const d = S.dialog; if (!d || !d.lines[d.i].opts) return;
    if (d.remote) { if (d.myPick === undefined) { d.myPick = k; NET.send('pick', k); playSfx('click', 0.25); renderDialog(); } }
    else if (d.choose) d.choose(k, 1);
  }
  function stepDialog(dt) {
    const d = S.dialog, line = d.lines[d.i];
    if (d.shown < line.t.length) d.shown = Math.min(line.t.length, d.shown + dt * TSPEED);
    if (line.opts && d.shown >= line.t.length) {   // 보기 고르기: ↑↓ 로 옮기고 Space 로 고름
      const n = line.opts.length;
      const done = d.remote ? d.myPick !== undefined : d.picks && d.picks[1] !== null;
      if (done) { take('up'); take('down'); take('left'); take('right'); take('ok'); renderDialog(); return; }
      if (take('up') || take('left')) { d.sel = ((d.sel || 0) + n - 1) % n; playSfx('click', 0.15); }
      if (take('down') || take('right')) { d.sel = ((d.sel || 0) + 1) % n; playSfx('click', 0.15); }
      if (take('ok')) pickOpt(d.sel || 0);
      renderDialog(); return;
    }
    if (take('ok')) {
      if (d.shown < line.t.length) d.shown = line.t.length;
      else if (d.remote) { NET.send('ok'); playSfx('click', 0.2); }
      else if ((playSfx('click', 0.28), ++d.i >= d.lines.length)) { const t = d.then; S.dialog = null; renderDialog(); t && t(); return; }
      else d.shown = 0;
    }
    renderDialog();
  }

  // ---------------- notebook ----------------
  function openNotebook(fresh) {
    const ul = $('nb-lines'); ul.innerHTML = '';
    for (let i = 0; i < 7; i++) {
      const li = document.createElement('li');
      if (i < 6 && S.st.notes.includes(i)) {
        li.textContent = NOTE_LINES[i] + '.';
        if (i === fresh) li.className = 'fresh';
      }
      ul.appendChild(li);
    }
    $('nb-sub').textContent = fresh !== null && fresh !== undefined ? '수첩에 한 줄을 적었습니다.' : '';
    if (fresh !== null && fresh !== undefined) setTimeout(() => playSfx('pencil', 0.4), 80);   // 글씨가 써지는 동안
    $('notebook').hidden = false;
    $('btn-note').classList.remove('pulse'); tutEvent('note');
    renderDialog();
    return new Promise(res => { S.overlay = { el: $('notebook'), res, info: fresh != null ? { kind: 'note', fresh, notes: S.st.notes.slice() } : null }; document.body.classList.add('talking'); });   // 이야기 속에서 새로 적을 때만 친구 화면에도 펼침
  }
  $('btn-note').onclick = () => { if (!S.busy && !S.dialog && !S.overlay) openNote(); };
  // 수첩은 각자 펼쳐 봄 (2P도 같은 수첩 내용을 자기 화면에서 열어 볼 수 있음)
  function openNote() { run(() => openNotebook(null)); }


  // ---------------- 직접 그리기: 종이봉투 얼굴 ----------------
  const DRAW_COLS = ['#5a3a26', '#2f2a28', '#d9493a', '#ef8f9a', '#f0a035', '#e8c840', '#5f9a4a', '#4a7fc0'];
  function bagPath(c) {   // 900×900 캔버스 위 종이봉투 (아래가 뜯긴 모양)
    c.beginPath(); c.moveTo(215, 150); c.quadraticCurveTo(450, 128, 685, 150); c.lineTo(722, 742);
    const n = 11, x0 = 722, x1 = 178;
    for (let i = 1; i <= n * 2; i++) c.lineTo(x0 + (x1 - x0) * i / (n * 2), i % 2 ? 790 : 742);
    c.closePath();
  }
  function paintBag(c) {
    c.save(); bagPath(c);
    const g = c.createLinearGradient(0, 140, 0, 790); g.addColorStop(0, '#e2b77c'); g.addColorStop(1, '#cf9c5e');
    c.fillStyle = g; c.fill(); c.clip();
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 2600; i++) { c.fillStyle = `rgba(${rnd() < .5 ? '255,240,210' : '120,70,30'},${0.05 + rnd() * 0.07})`; c.fillRect(150 + rnd() * 600, 130 + rnd() * 670, 2 + rnd() * 5, 2 + rnd() * 5); }
    c.strokeStyle = 'rgba(120,70,30,.13)'; c.lineWidth = 3;   // 구김
    for (let i = 0; i < 9; i++) { c.beginPath(); let x = 200 + rnd() * 500, y = 160 + rnd() * 560; c.moveTo(x, y); for (let j = 0; j < 3; j++) { x += (rnd() - .5) * 160; y += (rnd() - .5) * 120; c.lineTo(x, y); } c.stroke(); }
    c.fillStyle = 'rgba(110,60,20,.16)'; c.fillRect(150, 130, 70, 680); c.fillRect(680, 130, 70, 680);   // 옆면 그늘
    c.restore();
    c.save(); bagPath(c); c.strokeStyle = '#8a5a32'; c.lineWidth = 5; c.lineJoin = 'round'; c.stroke(); c.restore();
    // 눈 구멍
    c.fillStyle = '#4a3020';
    [[365, 375], [535, 375]].forEach(([x, y]) => { c.beginPath(); c.ellipse(x, y, 30, 42, 0, 0, 7); c.fill(); });
  }
  function startDraw(o = {}) {
    return new Promise(res => {
      $('draw-title').textContent = o.title || '종이봉투에 내 얼굴을 그려 보세요';
      $('draw-sub').textContent = o.sub || '마우스나 손가락으로 쓱쓱! 삐뚤어져도 괜찮아요.';
      $('draw-cv').style.boxShadow = o.color ? `0 0 0 6px ${o.color}, 0 12px 40px rgba(0,0,0,.45)` : '';
      const cv = $('draw-cv'), c = cv.getContext('2d');
      const ink = document.createElement('canvas'); ink.width = ink.height = 900; const ic = ink.getContext('2d');
      const grain = document.createElement('canvas'); grain.width = grain.height = 900; const gc = grain.getContext('2d');
      for (let i = 0; i < 26000; i++) { gc.fillStyle = `rgba(0,0,0,${0.25 + Math.random() * 0.6})`; gc.fillRect(Math.random() * 900, Math.random() * 900, 1.6, 1.6); }
      const strokes = []; let cur = null, col = DRAW_COLS[0], w = 18;
      const seg = (st, a, b) => { ic.strokeStyle = st.c; ic.lineWidth = st.w; ic.lineCap = ic.lineJoin = 'round'; ic.globalAlpha = 0.92;
        ic.beginPath(); ic.moveTo(a[0], a[1]); ic.lineTo(b[0], b[1]); ic.stroke();
        ic.lineWidth = st.w * 0.45; ic.globalAlpha = 0.35; ic.beginPath(); ic.moveTo(a[0] + st.w * .2, a[1] - st.w * .15); ic.lineTo(b[0] + st.w * .2, b[1] - st.w * .15); ic.stroke(); ic.globalAlpha = 1; };
      const redrawInk = () => { ic.clearRect(0, 0, 900, 900); for (const st of strokes) { if (st.p.length === 1) seg(st, st.p[0], [st.p[0][0] + .1, st.p[0][1]]); for (let i = 1; i < st.p.length; i++) seg(st, st.p[i - 1], st.p[i]); } };
      const render = () => {
        c.clearRect(0, 0, 900, 900); paintBag(c);
        c.save(); bagPath(c); c.clip(); c.drawImage(ink, 0, 0); c.globalCompositeOperation = 'destination-out'; c.globalAlpha = 0.5;
        // 크레파스 질감: 그린 선에만 작은 빈틈
        const tmp = document.createElement('canvas'); tmp.width = tmp.height = 900; const tc = tmp.getContext('2d');
        tc.drawImage(grain, 0, 0); tc.globalCompositeOperation = 'destination-in'; tc.drawImage(ink, 0, 0);
        c.drawImage(tmp, 0, 0); c.restore();
      };
      // 원래 봉투(빈 봉투)만 미리 그려 둔 판
      const at = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * 900 / r.width, (e.clientY - r.top) * 900 / r.height]; };
      let raf = 0; const soon = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); };
      cv.onpointerdown = e => { e.preventDefault(); try { cv.setPointerCapture(e.pointerId); } catch (er) {} cur = { c: col, w, p: [at(e)] }; strokes.push(cur); seg(cur, cur.p[0], [cur.p[0][0] + .1, cur.p[0][1]]); soon(); playSfx('pencil', 0.12); };
      cv.onpointermove = e => { if (!cur) return; const p = at(e), q = cur.p[cur.p.length - 1]; if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 2) return; cur.p.push(p); seg(cur, q, p); soon(); };
      cv.onpointerup = cv.onpointercancel = () => { cur = null; };
      const cols = $('draw-cols'); cols.innerHTML = '';
      DRAW_COLS.forEach((cc, i) => { const b = document.createElement('button'); b.style.background = cc; if (!i) b.className = 'on';
        b.onclick = () => { col = cc; [...cols.children].forEach(x => x.classList.toggle('on', x === b)); }; cols.appendChild(b); });
      [...$('draw-size').children].forEach(b => b.onclick = () => { w = +b.dataset.w; [...$('draw-size').children].forEach(x => x.classList.toggle('on', x === b)); });
      [...$('draw-size').children].forEach(x => x.classList.toggle('on', x.dataset.w === '18'));
      const undo = () => { strokes.pop(); redrawInk(); render(); };
      $('draw-undo').onclick = undo;
      $('draw-clear').onclick = () => { strokes.length = 0; redrawInk(); render(); };
      const onKey = e => { if ((e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) || e.code === 'Backspace') { e.preventDefault(); undo(); } };
      addEventListener('keydown', onKey);
      $('draw-done').onclick = () => {
        removeEventListener('keydown', onKey);
        let url = null;
        if (strokes.length) {   // 봉투 부분만 잘라 투명 배경 PNG로
          const out = document.createElement('canvas'); out.width = 600; out.height = 700; const oc = out.getContext('2d');
          oc.drawImage(cv, 140, 110, 620, 720, 0, 0, 600, 700 * 600 / 620 * 620 / 600);
          url = out.toDataURL('image/png');
          if (!o.friend) { S.st.face = url; save(); }
        }
        $('draw').hidden = true; S.drawing = false; document.body.classList.remove('talking'); playSfx('page', 0.4);
        res(url);
      };
      render(); $('draw').hidden = false; S.drawing = true; document.body.classList.add('talking');
      for (const k in keys) keys[k] = false;
    });
  }

  // ---------------- ending ----------------
  // 오늘의 기록: 수첩 여섯 줄 + 미니 게임 결과를 별로 → 그다음 엔딩
  const STARS = { great: 3, good: 2, soft: 1 };
  const REC_ROWS = [
    { ic: '🥔', d: r => ({ great: '호호 불어 맛있게 먹었어요', good: '조금 식혀서 맛있게 먹었어요', soft: '앗 뜨거! 그래도 맛있게 먹었어요' })[r.blow] || '할아버지가 구워 주신 감자를 먹었어요', s: r => STARS[r.blow] },
    { ic: '☁️', d: () => '구름 속에서 양과 물고기, 토끼를 찾았어요' },
    { ic: '🐶', d: r => ({ great: '한 번도 물러서지 않았어요', good: '후들후들, 그래도 해냈어요', soft: '무서웠지만 한 걸음 나아갔어요' })[r.courage] || '여자아이를 지켜 주었어요', s: r => STARS[r.courage] },
    { ic: '👋', d: r => r.greet && r.greet.length ? `큰 목소리로 인사한 사람: ${r.greet.filter(g => g === 'great').length}명` : '시장 사람들에게 인사했어요',
      s: r => r.greet && r.greet.length ? Math.round(r.greet.reduce((a, g) => a + STARS[g], 0) / r.greet.length) : 0 },
    { ic: '🪵', d: r => r.lift && r.lift.length ? `번쩍 든 나무 조각: ${r.lift.filter(g => g === 'great').length}개 / 3개` : '흩어진 나무 조각 3개를 모두 옮겼어요',
      s: r => r.lift && r.lift.length ? Math.round(r.lift.reduce((a, g) => a + STARS[g], 0) / r.lift.length) : 0 },
    { ic: '🔍', d: () => '신기한 물건 3개를 구경했어요' },
  ];
  // ---- 오늘의 나: 고른 것 + 미니 게임으로 쌓인 성격 → 칭호 ----
  const TRAITS = [
    { k: '다정', ic: '🌻', adj: '다정한', noun: '해바라기', why: '다른 사람 마음을 먼저 살피는 아이' },
    { k: '용기', ic: '🦁', adj: '용감한', noun: '꼬마 사자', why: '무서워도 한 걸음 나아가는 아이' },
    { k: '호기심', ic: '🔍', adj: '궁금한 게 많은', noun: '꼬마 탐험가', why: '궁금한 건 꼭 물어보는 아이' },
    { k: '상상', ic: '🌈', adj: '상상이 반짝이는', noun: '구름 화가', why: '세상을 상상으로 색칠하는 아이' },
    { k: '활발', ic: '☀️', adj: '씩씩한', noun: '햇살', why: '먼저 웃으며 인사하는 아이' },
  ];
  const myP = () => MP.guest || MP.side === 2 ? 2 : 1;
  function todayTitle(st, who = 1) {
    const T = Object.assign({}, (who === 2 ? st.traits2 : st.traits) || {}), r = (who === 2 ? st.rec2 : st.rec) || {}, add = (k, n) => T[k] = (T[k] || 0) + n;
    if (r.courage === 'great') add('용기', 1);
    if (r.greet && r.greet.filter(g => g === 'great').length >= 2) add('활발', 1);
    if (r.lift && r.lift.filter(g => g === 'great').length >= 2) add('다정', 0.5);
    const order = TRAITS.map(t => t.k);
    const rank = TRAITS.slice().sort((a, b) => (T[b.k] || 0) - (T[a.k] || 0) || order.indexOf(a.k) - order.indexOf(b.k));
    const top = rank[0], second = rank[1];
    const title = (T[second.k] || 0) > 0 ? `${second.adj} ${top.noun}` : `${top.adj} ${top.noun}`;
    return { title, ic: top.ic, why: top.why, T };
  }
  // '오늘의 나' 칭호: 내 것 + (친구와 하기라면) 친구가 보내 준 칭호
  const myTitle = () => { const t = todayTitle(S.st, 1); return { title: t.title, ic: t.ic, why: t.why, T: t.T }; };
  function renderTitles() {
    const tb = $('rec-title'), me = myP(), other = me === 1 ? 2 : 1, two = MP.started && !S.vs;
    const block = (tt, who) => tt
      ? `<div class="pt${who === me ? ' me' : ''}">${two ? `<em class="t${who}">${who}P${who === me ? ' (나)' : ''}</em>` : '<small>오늘의 나는…</small>'}<b>${tt.ic} ${tt.title}</b><span>${tt.why}</span>`
        + `<div class="tr">${TRAITS.map(t => `<i title="${t.k}">${t.ic}${'●'.repeat(Math.round(tt.T[t.k] || 0)) || '·'}</i>`).join('')}</div></div>`
      : `<div class="pt"><em class="t${who}">${who}P</em><b>…</b><span>친구는 아직 여행 중이에요</span></div>`;
    const mine = myTitle(), b = { [me]: mine, [other]: MP.friendTitle || null };
    tb.classList.toggle('two', two);
    tb.innerHTML = two ? `<small>오늘 우리는 서로 다른 아이였어요</small><div class="pts">${block(b[1], 1)}${block(b[2], 2)}</div>` : block(mine, 1);
  }
  function endCaptions() {
    const me = myP(), mine = myTitle(), ft = MP.friendTitle, two = MP.started && !S.vs;
    $('end-title').textContent = `오늘의 나 — ${mine.ic} ${mine.title}`;
    if (!two) return;
    const b = { [me]: mine, [me === 1 ? 2 : 1]: ft };
    $('end-faces').querySelectorAll('figcaption').forEach((fc, i) => { const t = b[i + 1];
      fc.innerHTML = `<b class="t${i + 1}">${i + 1}P</b> ${t ? t.ic + ' ' + t.title : '…'}<br><small>${i ? '1P' : '2P'}가 그려 준 얼굴</small>`; });
    if (MP.faces && MP.faces[1] && MP.faces[2]) $('end-title').textContent = '오늘 우리는 서로 다른 아이였어요';
  }
  function showRecord() {
    const r = S.st.rec || {}, ul = $('rec-list'); ul.innerHTML = '';
    let got = 0, max = 0;
    REC_ROWS.forEach((row, i) => {
      if (!S.st.notes.includes(i)) return;
      const li = document.createElement('li'), st = row.s ? row.s(r) : 0;
      li.style.animationDelay = (0.35 + ul.children.length * 0.45) + 's';
      li.innerHTML = `<span class="ic">${row.ic}</span><span><b>${NOTE_LINES[i]}</b><small>${row.d(r)}</small></span>`
        + (st ? `<span class="st">${'★'.repeat(st)}<i>${'★'.repeat(3 - st)}</i></span>` : '<span></span>');
      if (row.s && st) { got += st; max += 3; }
      ul.appendChild(li);
    });
    const tot = $('rec-total');
    tot.style.animationDelay = (0.5 + ul.children.length * 0.45) + 's';
    tot.textContent = max ? `오늘 모은 별 ★ ${got} / ${max}` + (got === max ? ' — 정말 멋진 하루!' : got >= max - 2 ? ' — 씩씩한 하루!' : ' — 나다운 하루!') : '나다운 하루였어요!';
    renderTitles();
    const tb = $('rec-title');
    tb.style.animationDelay = (0.9 + ul.children.length * 0.45) + 's';
    $('record').hidden = false; playSfx('page', 0.45);
    [...ul.children].forEach((li, i) => setTimeout(() => playSfx('pencil', 0.18), (0.35 + i * 0.45) * 1000));
    return new Promise(res => { S.overlay = { el: $('record'), res }; document.body.classList.add('talking'); });
  }
  async function showEnding() {
    if (MP.on) NET.send('endTitle', myTitle());
    await showRecord();
    ['hud', 'topr', 'mp-chip', 'tip', 'pad'].forEach(id => { const e = $(id); if (e) e.hidden = true; });   // 엔딩 위에 버튼들이 남지 않게
    const face = S.st.face, two = !!(MP.faces && MP.faces[1] && MP.faces[2]);
    $('ending').classList.toggle('has-face', !!face || two);
    $('ending').classList.toggle('two', two);
    if (face) $('end-face').src = face;
    endCaptions();
    if (two) { $('end-f1').src = MP.faces[1]; $('end-f2').src = MP.faces[2]; $('ending').querySelector('.cap').textContent = '오늘 친구와 서로 그려 준 얼굴'; }
    $('ending').hidden = false;
    S.st.ended = true; save();
  }
  $('btn-save-face').onclick = () => { if (!S.st.face) return; const a = document.createElement('a'); a.href = S.st.face; a.download = '내가_그린_내_얼굴.png'; a.click(); };
  $('btn-restart').onclick = () => { try { localStorage.removeItem(SAVE_KEY); } catch (e) {} location.reload(); };

  // ---------------- actions ----------------
  function nearDoor() {
    const m = S.map, h = S.hero;
    if (!m || m.type !== 'side') return null;
    const [y0] = sideBand(m);
    const zd = m.doors.find(d => d.zoneY !== undefined && h.x >= d.x0 - 60 && h.x <= d.x1 + 60 && h.y <= d.zoneY + 120);
    if (zd) return zd;
    if (m.walk ? freeSide(m, h.x, h.y - 50) : h.y > y0 + 45) return null;
    return m.doors.find(d => h.x >= d.x0 && h.x <= d.x1) || null;
  }
  function useDoor(d) {
    if (d.can && !d.can(S.st)) { S.hero.y += 30; run(G => G.say(d.no)); return; }
    if (d.zoneY === undefined && !S.fading) playSfx('door', 0.4);   // 계단은 문소리 없음
    transfer(d.to, d.at, d.dir);
  }
  function aheadTiles() {
    const h = S.hero, [dx, dy] = DXY[h.dir];
    return [24, 44].map(r => [Math.floor((h.x + dx * r) / TILE), Math.floor((h.y + dy * r) / TILE)]);
  }
  function tryAction() {
    const m = S.map, h = S.hero;
    const npc = nearestNpc();
    if (!npc && nearFriend()) { run(friendTalk); return; }
    if (npc) {
      if (!npc.log && !npc.dog) {   // 서로 바라보기
        const dx = npc.x + ox(npc) - h.x, dy = npc.y - h.y;
        S.npcDir[npc.id] = m.type === 'top' && Math.abs(dy) > Math.abs(dx) ? (dy > 0 ? 'up' : 'down') : (dx > 0 ? 'left' : 'right');
        if (m.type === 'top') h.dir = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
        else h.dir = dx < 0 ? 'left' : 'right';
      }
      tutEvent('talk');
      if (!npc.log) (S.hops = S.hops || {})[npc.id] = S.t;   // 말을 걸면 깡충
      run(npc.talk); return;
    }
    const door = nearDoor();
    if (door) { useDoor(door); return; }
    const ex = findExamine();
    if (ex) run(ex.run);
  }
  function findExamine() {
    const m = S.map, h = S.hero;
    let ex;
    if (m.type === 'side') {
      const [y0] = sideBand(m);
      ex = EXAMINES.find(e => e.map === S.mapId && e.x0 !== undefined && h.y < y0 + 45 && h.x >= e.x0 && h.x <= e.x1);
    } else {
      const ts = aheadTiles();
      const cs = m.charScale || 1, [dx, dy] = DXY[h.dir];
      const pts = [30, 60, 95].map(r => [h.x + dx * r * cs, h.y + dy * r * cs]);
      ex = EXAMINES.find(e => e.map === S.mapId && (
        (e.rect && pts.some(([x, y]) => x >= e.rect[0] && x <= e.rect[2] && y >= e.rect[1] && y <= e.rect[3])) ||
        (e.tiles && e.tiles.some(([a, b]) => ts.some(([x, y]) => x === a && y === b)))));
    }
    return ex;
  }

  // ---------------- update ----------------
  function update(dt) {
    S.t += dt;
    if (MP.on) mpUpdate(dt);
    stepMusic(dt);
    ambientUpdate();
    if (S.fading) {
      const f = S.fading; f.t += dt;
      if (!f.done && f.t >= 0.3) { f.done = true; f.fn && f.fn(); }
      if (S.mapWait) { f.t = Math.min(f.t, 0.3); S.fade = 1; S.waitT = (S.waitT || 0) + dt; return; }   // 다음 장면 그림이 아직 오는 중
      S.waitT = 0;
      S.fade = f.t < 0.3 ? f.t / 0.3 : Math.max(0, 1 - (f.t - 0.3) / 0.3);
      if (f.t >= 0.6) { S.fading = null; S.fade = 0; f.res(); }
      return;
    }
    for (const a of S.anims) {
      a.t += dt; const p = Math.min(1, a.t / a.sec);
      S.off[a.id] = [a.dx * p, a.dy * p];
      if (p >= 1) { a.done = true; a.res(); }
    }
    S.anims = S.anims.filter(a => !a.done);

    if (take('pause')) { const was = S.paused; setPause(!was); if (was) ensureFull(); }
    if (S.paused) { stepPause(); tutUpdate(dt); return; }
    if (DEBUG && take('menu')) toggleMenu();
    if (menuOpen) return;
    if (S.drawing) { for (const k in pressed) pressed[k] = false; return; }
    if (S.overlay) {
      if (take('ok')) { const o = S.overlay; if (o.remote) NET.send('ok'); else { o.el.hidden = true; S.overlay = null; renderDialog(); o.res(); } }
      tutUpdate(dt); return;
    }
    if (S.mini) { if (S.mini.remote) remoteMini(); else stepMini(dt); S.hero.moving = false; tutUpdate(dt); return; }
    if (S.dialog) { stepDialog(dt); S.hero.moving = false; tutUpdate(dt); return; }
    if (DEBUG && take('look')) {
      const order = Object.keys(LOOKS);
      S.look = order[(order.indexOf(S.look) + 1) % order.length];
      toast(LOOKS[S.look].label);
    }
    if (S.busy) { S.hero.moving = false; take('ok'); tutUpdate(dt); return; }
    if (take('note') && !$('btn-note').hidden) { openNote(); return; }

    if (!S.map) return;   // 2P: 방장이 첫 장면에 들어갈 때까지 기다림
    const h = S.hero, m = S.map;
    let vx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    let vy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    if (vx && vy) { vx *= 0.7071; vy *= 0.7071; }
    h.moving = !!(vx || vy);
    if (h.moving) {
      h.dir = vx ? (vx < 0 ? 'left' : 'right') : (vy < 0 ? 'up' : 'down');
      const runMul = keys.run ? RUN_MULT : 1; h.running = !!keys.run;   // Shift 누르면 달리기
      h.anim += dt * 7 * (keys.run ? 1.6 : 1);
      const sp = (m.type === 'side' ? SIDE_SPEED : TOP_SPEED) * runMul * dt;
      if (m.type === 'side') {
        const [w] = sizeOf(m), [y0] = sideBand(m);
        const nx = h.x + vx * sp, ny = m.walk ? h.y + vy * sp : Math.max(y0, h.y + vy * sp);
        const okEdge = x => x < 6 || x > w - 6;   // 화면 끝은 맵 이동 판정용으로 열어 둠
        if (!npcBlocks(nx, h.y) && (okEdge(nx) || freeSide(m, nx, h.y))) h.x = nx;
        else if (vx && !vy && m.walk) {   // 비탈길: 옆으로만 눌러도 길을 따라 위아래로 미끄러지듯
          for (let d = 2; d <= Math.abs(vx * sp) * 2 + 18; d += 2) {
            if (freeSide(m, nx, h.y - d) && !npcBlocks(nx, h.y - d)) { h.x = nx; h.y -= d; break; }
            if (freeSide(m, nx, h.y + d) && !npcBlocks(nx, h.y + d)) { h.x = nx; h.y += d; break; }
          }
        }
        if (!npcBlocks(h.x, ny) && freeSide(m, h.x, ny)) h.y = ny;
        else if (vy && !vx && m.walk) {   // 계단·비탈: 위아래로만 눌러도 길을 따라 옆으로 비켜 감
          for (let d = 2; d <= Math.abs(vy * sp) * 2 + 40; d += 2) {
            if (freeSide(m, h.x + d, ny) && !npcBlocks(h.x + d, ny)) { h.x += d; h.y = ny; break; }
            if (freeSide(m, h.x - d, ny) && !npcBlocks(h.x - d, ny)) { h.x -= d; h.y = ny; break; }
          }
        }
        for (const d of m.doors) if (d.zoneY !== undefined && h.x >= d.x0 && h.x <= d.x1 && h.y <= d.zoneY) { useDoor(d); break; }
        if (keys.up && (m.walk ? !freeSide(m, h.x, h.y - 8) : h.y <= y0 + 1)) { const d = nearDoor(); if (d && d.zoneY === undefined) useDoor(d); }
        if (h.x < 6 && keys.left) {
          if (m.left && (!m.canLeft || m.canLeft(S.st))) transfer(m.left, m.leftAt || [sizeOf(MAPS[m.left])[0] - 40, h.y], 'left');
          else if (m.left) nudge('아직 여기서 할 일이 남았어요.');
          else nudge('← 지나온 길이에요. 앞으로 가 보자!');
        }
        else if (h.x > w - 6 && m.right) {
          if (!m.canRight || m.canRight(S.st)) transfer(m.right, m.rightAt || [40, h.y], 'right');
          else nudge('아직 여기서 할 일이 남았어요.');
        }
        clampHero();
      } else {
        const nx = h.x + vx * sp, ny = h.y + vy * sp;
        if (freeTop(m, nx, h.y) && !npcBlocks(nx, h.y)) h.x = nx;
        if (freeTop(m, h.x, ny) && !npcBlocks(h.x, ny)) h.y = ny;
        if (tileAt(m, h.x, h.y) === 'D') {
          if (m.canExit && !m.canExit(S.st)) { h.y -= 26; h.dir = 'up'; run(G => G.say(m.noExit)); }
          else { if (!S.fading) playSfx('door', 0.4); transfer(m.exit.to, m.exit.at, m.exit.dir); }
        }
      }
    } else h.anim = 0;
    stepSounds();
    tutUpdate(dt);
    if (take('ok')) tryAction();
    updateCamera(false);
  }

  // ---------------- draw ----------------
  const PATTERN = [1, 0, 1, 2];
  function draw() {
    MK.hits = [];   // 이번 화면에 그린 느낌표들 (사람 머리 위 + 물건)
    ctx.fillStyle = '#16111a'; ctx.fillRect(0, 0, CW, CH);
    if (!S.map) return;
    if (!bgNow()) {   // 그림이 아직 오는 중
      ctx.fillStyle = '#2a1d16'; ctx.fillRect(0, 0, CW, CH);
      ctx.fillStyle = 'rgba(255,243,220,.75)'; ctx.font = `${Math.round(18 * DPR)}px "Gowun Dodum", sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('그림책 장을 넘기는 중…', CW / 2, CH / 2); return;
    }
    const s = S.scale, cx = S.cam.x, cy = S.cam.y;
    const bgc = FXON && !EDIT && BGFX.ok && S.map.type === 'side' && IMG['fx:' + S.map.bg]
      && BGFX.render(bgNow(), IMG['fx:' + S.map.bg], [cx, cy, CW / s, CH / s], S.t, { outdoor: S.map.type === 'side', wind: S.map.type === 'side' ? 1 : 1.9, sky: hasClouds(S.mapId) ? 0 : 1 });
    if (bgc) { ctx.imageSmoothingEnabled = true; ctx.drawImage(bgc, 0, 0, bgc.width, bgc.height, 0, 0, CW, CH); ctx.imageSmoothingEnabled = false; }
    else ctx.drawImage(bgNow(), cx, cy, CW / s, CH / s, 0, 0, CW, CH);
    const fx = FXON && !EDIT && FX[S.mapId];
    if (fx && fx.rays) drawRays(fx.rays, W2SX(cx, cy, s));
    if (FX[S.mapId] && FX[S.mapId].layer) drawLayer(FX[S.mapId].layer, cx, cy, s, !!fx);
    drawPaint(cx, cy, s, FXON && !EDIT);
    const k = (S.map.type === 'side' ? SIDE_CHAR : TOP_CHAR * (S.map.charScale || 1)) * s;
    const W2S = (x, y) => [(x - cx) * s, (y - cy) * s];

    // y 순서대로 그리기
    const items = visibleNpcs().map(n => ({ y: n.y + oy(n), draw: () => drawNpc(n, ...W2S(n.x + ox(n), n.y + oy(n)), k) }));
    items.push({ y: S.hero.y, draw: () => { try { drawDust(k, W2S); } catch (e) {} drawHero(...W2S(S.hero.x, S.hero.y), k); } });
    const otherHere = MP.on && MP.other.seen && MP.other.map === S.mapId;
    if (otherHere) items.push({ y: MP.other.y, draw: () => drawOther(...W2S(MP.other.x, MP.other.y), k) });
    items.sort((a, b) => a.y - b.y).forEach(i => i.draw());
    if (MP.on) {   // 1P·2P 표 (머리 위)
      const tagH = 96 * k * 1.02;
      const [mx, my] = W2S(S.hero.x, S.hero.y); pTag(mx, my - tagH, MP.host ? 1 : 2, k);
      if (otherHere) { const [ox2, oy2] = W2S(MP.other.x, MP.other.y); pTag(ox2, oy2 - tagH, MP.host ? 2 : 1, k); emoBubble(MP.emo && MP.emo.other, ox2, oy2 - tagH - 30 * k, k); }
      emoBubble(MP.emo && MP.emo.me, mx, my - tagH - 30 * k, k);
    }
    // 조사할 수 있는 물건 위 느낌표
    EXAMINES.forEach((ex, i) => {
      if (ex.map !== S.mapId || !ex.mark || !(MARKED || ex.mark(S.st))) return;
      let wx, wy;
      // 물건 아래쪽(바닥 가까이)에 표시 — 높은 선반 위는 화면 밖으로 잘리기 쉬움
      if (ex.rect) { wx = (ex.rect[0] + ex.rect[2]) / 2; wy = ex.rect[3] - 12; }
      else if (ex.tiles) { const xs = ex.tiles.map(t => t[0]), ys = ex.tiles.map(t => t[1]);
        wx = (Math.min(...xs) + Math.max(...xs) + 1) / 2 * TILE; wy = (Math.max(...ys) + 1) * TILE - 12; }
      else { wx = (ex.x0 + ex.x1) / 2; wy = S.map.walkTop - 40; }
      const [mx, my] = W2S(wx, wy);
      placeMark(ex.key || ex.map + '#' + i, mx, my, k, true);
    });

    // 표시: 문, 대화 가능한 사람
    if (!S.dialog && !S.busy && !S.overlay && !S.paused && !S.fading) {
      const npc = nearestNpc();
      const [hx, hy] = W2S(S.hero.x, S.hero.y);
      // 말 걸 수 있는 다른 사람 머리 위 '…'
      for (const n of nearNpcs()) {
        if (n === npc || n.log || (n.mark && n.mark(S.st)) || !n.talk) continue;
        const d = Math.hypot(n.x + ox(n) - S.hero.x, n.y + oy(n) - S.hero.y);
        if (d > (S.map.type === 'side' ? 560 : 300 * (S.map.charScale || 1))) continue;
        const [nx, ny] = W2S(n.x + ox(n), n.y + oy(n)); dots(nx, ny - npcTop(n, k) - 4 * k, k, Math.min(1, (560 - d) / 200 + 0.3));
      }
      if (npc) { const [nx, ny] = W2S(npc.x + ox(npc), npc.y + oy(npc)); promptAt(nx, ny - npcTop(npc, k) - ((npc.mark && npc.mark(S.st)) ? 42 * k : 6 * k), 'Space', npc.name); }
      else {
        const d = nearDoor();
        if (d && (!d.can || d.can(S.st))) promptAt(hx, hy - 100 * k, d.zoneY !== undefined ? '↑' : '↑', d.label);
        else { const ex = findExamine(); if (ex) promptAt(hx, hy - 100 * k, 'Space', '살펴보기'); }
      }
    }
    if (fx) drawParticles(fx.particles, cx, cy, s);
    drawConfetti(cx, cy, s, k);
    // 노을 / 밤
    if (S.st.tint && S.map.noTint !== true && S.map.noTint !== S.st.tint) {
      ctx.save(); ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = S.st.tint === 'sunset' ? 'rgb(255,196,160)' : 'rgb(96,104,170)';
      ctx.fillRect(0, 0, CW, CH); ctx.restore();
      if (S.st.tint === 'sunset') { ctx.fillStyle = 'rgba(255,120,60,0.08)'; ctx.fillRect(0, 0, CW, CH); }
    }
    if (fx && fx.lamps) drawLamps(fx.lamps, cx, cy, s);
    if (EDIT) drawEditor();
    if (FXED) drawFxOverlay(cx, cy, s);
    // 장면 전환: 그림책처럼 주인공을 중심으로 동그랗게 닫혔다 열림
    if (S.fade > 0) {
      const [hx, hy] = W2S(S.hero.x, S.hero.y - 40), R = Math.hypot(CW, CH) * Math.pow(1 - S.fade, 1.4);
      ctx.save(); ctx.fillStyle = '#2a1d16';
      ctx.beginPath(); ctx.rect(0, 0, CW, CH); if (R > 1) ctx.arc(hx, hy, R, 0, Math.PI * 2, true); ctx.fill('evenodd');
      if (R > 1) { const g = ctx.createRadialGradient(hx, hy, R * 0.75, hx, hy, R); g.addColorStop(0, 'rgba(42,29,22,0)'); g.addColorStop(1, 'rgba(42,29,22,0.85)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(hx, hy, R, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
    }
    // 은은한 가장자리 그늘 (그림책 한 장처럼)
    if (!VIG.c || VIG.w !== CW || VIG.h !== CH) {
      VIG.c = document.createElement('canvas'); VIG.c.width = VIG.w = CW; VIG.c.height = VIG.h = CH;
      const x = VIG.c.getContext('2d'), g = x.createRadialGradient(CW / 2, CH / 2, Math.min(CW, CH) * 0.45, CW / 2, CH / 2, Math.hypot(CW, CH) * 0.62);
      g.addColorStop(0, 'rgba(70,40,20,0)'); g.addColorStop(1, 'rgba(70,40,20,0.22)'); x.fillStyle = g; x.fillRect(0, 0, CW, CH);
    }
    ctx.drawImage(VIG.c, 0, 0);
    if (S.mapWait && S.waitT > 0.4) {   // 다음 장면 그림을 받는 중이면 알려 줌 (멈춘 게 아니라는 표시)
      ctx.fillStyle = 'rgba(255,243,220,.8)'; ctx.font = `${Math.round(17 * DPR)}px "Gowun Dodum", sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('그림책 장을 넘기는 중' + '.'.repeat(1 + Math.floor(S.t * 3) % 3), CW / 2, CH / 2);
    }
  }
  const VIG = {};

  // ---------------- 배경 움직임: 햇살 · 떠다니는 것 · 불빛 ----------------
  const W2SX = (cx, cy, s) => (x, y) => [(x - cx) * s, (y - cy) * s];
  function drawRays(rays, W) {
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    rays.forEach(([x0, x1, x2, x3], i) => {   // 위쪽 x0~x1 에서 아래쪽 x2~x3 으로 비스듬히
      const a = 0.05 + 0.035 * Math.sin(S.t * 0.45 + i * 2.1) + 0.015 * Math.sin(S.t * 1.3 + i);
      const [ax, ay] = W(x0, -20), [bx] = W(x1, -20), [cx2, cy2] = W(x3, 520), [dx] = W(x2, 520);
      const g = ctx.createLinearGradient(0, ay, 0, cy2);
      g.addColorStop(0, `rgba(255,240,190,${a})`); g.addColorStop(1, 'rgba(255,240,190,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, ay); ctx.lineTo(cx2, cy2); ctx.lineTo(dx, cy2); ctx.closePath(); ctx.fill();
    });
    ctx.restore();
  }
  const PARTS = { map: null, list: [] };
  const PCOUNT = { petal: 16, leaf: 12, pollen: 26, mote: 22, dust: 30 };
  function spawnPart(kind, vx, vy, vw, vh, anywhere) {
    const r = Math.random;
    const p = { kind, x: vx + r() * vw, y: anywhere ? vy + r() * vh : vy - 20, ph: r() * 6.28, sz: 0.7 + r() * 0.6, rot: r() * 6.28, hue: r() };
    if (kind === 'petal') { p.vx = 22 + r() * 18; p.vy = 18 + r() * 14; if (!anywhere && r() < 0.5) { p.x = vx - 20; p.y = vy + r() * vh * 0.7; } }
    if (kind === 'leaf') { p.vx = 8 + r() * 14; p.vy = 26 + r() * 16; }
    if (kind === 'pollen' || kind === 'dust' || kind === 'mote') { p.y = vy + r() * vh; p.x = vx + r() * vw; p.vx = (r() - 0.5) * 8; p.vy = kind === 'mote' ? -6 - r() * 6 : (r() - 0.5) * 6; p.life = 0; p.max = 5 + r() * 6; }
    return p;
  }
  function drawParticles(kind, cx, cy, s) {
    if (!kind) return;
    const vw = CW / s, vh = CH / s, dt = Math.min(0.05, S.t - (PARTS.t || S.t)); PARTS.t = S.t;
    if (PARTS.map !== S.mapId) { PARTS.map = S.mapId; PARTS.list = []; for (let i = 0; i < PCOUNT[kind]; i++) PARTS.list.push(spawnPart(kind, cx, cy, vw, vh, true)); }
    ctx.save();
    for (let i = 0; i < PARTS.list.length; i++) {
      const p = PARTS.list[i];
      const wob = Math.sin(S.t * 1.6 + p.ph);
      p.x += (p.vx + wob * 10) * dt; p.y += (p.vy + Math.cos(S.t * 1.1 + p.ph) * 4) * dt; p.rot += dt * (1.2 + wob);
      if (p.life !== undefined) p.life += dt;
      const out = p.x < cx - 40 || p.x > cx + vw + 40 || p.y > cy + vh + 30 || p.y < cy - 60 || (p.life !== undefined && p.life > p.max);
      if (out) { PARTS.list[i] = spawnPart(kind, cx, cy, vw, vh, p.life !== undefined); continue; }
      const x = (p.x - cx) * s, y = (p.y - cy) * s, z = s * p.sz;
      if (kind === 'petal' || kind === 'leaf') {
        ctx.save(); ctx.translate(x, y); ctx.rotate(p.rot); ctx.scale(1, 0.55 + 0.45 * Math.abs(Math.sin(p.rot * 0.7)));
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = kind === 'leaf' ? (p.hue < 0.5 ? '#a8c25a' : '#d6c45a') : (p.hue < 0.65 ? '#fffaf0' : '#f6c6c2');
        const w = (kind === 'leaf' ? 9 : 6) * z, h = (kind === 'leaf' ? 4.5 : 4) * z;
        ctx.beginPath(); ctx.ellipse(0, 0, w, h, 0, 0, 7); ctx.fill();
        if (kind === 'leaf') { ctx.strokeStyle = 'rgba(90,110,40,.5)'; ctx.lineWidth = z * 0.8; ctx.beginPath(); ctx.moveTo(-w, 0); ctx.lineTo(w, 0); ctx.stroke(); }
        ctx.restore();
      } else {
        const fade = Math.min(1, p.life / 1.2, (p.max - p.life) / 1.2) * (0.6 + 0.4 * Math.sin(S.t * 3 + p.ph));
        const r = (kind === 'mote' ? 2.6 : kind === 'pollen' ? 1.8 : 1.5) * z;
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
        const col = kind === 'dust' ? '255,236,190' : kind === 'pollen' ? '255,250,210' : '255,214,120';
        g.addColorStop(0, `rgba(${col},${0.75 * fade})`); g.addColorStop(1, `rgba(${col},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r * 3, 0, 7); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
      }
    }
    ctx.restore();
  }
  // 떼어 낸 조각(깃발·커튼·잎사귀)을 원래 자리에 올려 살랑살랑 — 배경에선 지워져 있어서 꺼도 그대로 그림
  function drawLayer(L, cx, cy, s, move) {
    const im = IMG['layer:' + L.img]; if (!im) return;
    const t = S.t, X = x => (x - cx) * s, Y = y => (y - cy) * s;
    const sag = move ? 1.6 * Math.sin(t * 1.1) + 0.8 * Math.sin(t * 2.3 + 1) : 0;   // 줄이 살짝 출렁
    const ropeDy = x => { if (!L.rope) return 0; const a = L.rope[0][0], b = L.rope[L.rope.length - 1][0]; const u = (x - a) / (b - a); return u > 0 && u < 1 ? Math.sin(Math.PI * u) * sag : 0; };
    ctx.save(); ctx.imageSmoothingEnabled = true;
    if (L.rope) {
      ctx.lineCap = ctx.lineJoin = 'round';
      [['#8a5e2e', 3.2], ['#c9984f', 1.8]].forEach(([c, w]) => {
        ctx.strokeStyle = c; ctx.lineWidth = w * s; ctx.beginPath();
        L.rope.forEach(([x, y], i) => { const px = X(x), py = Y(y + ropeDy(x)); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
        ctx.stroke();
      });
    }
    L.pieces.forEach(([x, y, w, h, kind], i) => {
      const px = x + w / 2, py = y + (kind === 'flag' ? 7 : 2);
      let a = 0;
      if (move) {
        if (kind === 'flag') a = 0.06 * Math.sin(t * 1.7 + px * 0.021) + 0.025 * Math.sin(t * 3.1 + i);
        else if (kind === 'curtain') a = 0.022 * Math.sin(t * 0.9 + i * 1.3) + 0.008 * Math.sin(t * 2.2 + i);
        else a = (0.09 * Math.sin(t * 2.1 + i * 1.7) + 0.04 * Math.sin(t * 3.7 + i)) * (0.6 + 0.4 * Math.sin(t * 0.5 + i));
      }
      ctx.save(); ctx.translate(X(px), Y(py + (kind === 'flag' ? ropeDy(px) : 0))); ctx.rotate(a);
      ctx.drawImage(im, x, y, w, h, (x - px) * s, (y - py) * s, w * s, h * s);
      ctx.restore();
    });
    ctx.restore();
  }
  // ---------------- 목표 달성 폭죽: 주인공 머리 위에서 팡! ----------------
  const CONF = { list: [], pend: null, lastBig: -9 };
  function burst(big) {
    if (!big && S.t - CONF.lastBig < 0.6) return;          // 큰 폭죽 직후엔 작은 건 생략
    if (big) CONF.lastBig = S.t;
    CONF.pend = big ? 'big' : 'small';
  }
  // 은은한 불꽃놀이: 작은 빛 알갱이가 동그랗게 퍼졌다가 반짝이며 사라짐
  const SCOL = ['255,236,170', '255,250,225', '255,214,150', '238,220,255'];
  function drawConfetti(cx, cy, s, k) {
    if (CONF.pend) {
      const big = CONF.pend === 'big'; CONF.pend = null;
      const hx = S.hero.x, hy = S.hero.y - (92 * k / s) * 0.45;   // 몸통 가운데에서
      const shells = big ? [[0, 0, 0]] : [[0, 0, 0]];   // [x, y, 지연] — 완료는 크게 한 송이
      for (const [ox, oy, dl] of shells) {
        const n = big ? 30 : 10, col = SCOL[(Math.random() * SCOL.length) | 0];
        for (let i = 0; i < n; i++) {
          const a = i / n * Math.PI * 2 + Math.random() * 0.2, sp = (big ? 300 : 45) * (0.75 + Math.random() * 0.4);
          CONF.list.push({ x: hx + ox, y: hy + oy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: -dl, max: (big ? 1.3 : 0.9) + Math.random() * 0.35, big,
            c: Math.random() < 0.3 ? SCOL[1] : col, ph: Math.random() * 6, px: hx + ox, py: hy + oy });
        }
      }
    }
    if (!CONF.list.length) return;
    const dt = Math.min(0.05, S.t - (CONF.t ?? S.t)); CONF.t = S.t;
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    CONF.list = CONF.list.filter(p => (p.life += dt) < p.max);
    for (const p of CONF.list) {
      if (p.life < 0) continue;
      p.px = p.x; p.py = p.y;
      p.vx *= 1 - 2.6 * dt; p.vy = p.vy * (1 - 2.6 * dt) + 30 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      const u = p.life / p.max, tw = 0.65 + 0.35 * Math.sin(p.life * 28 + p.ph);
      const a = (u < 0.15 ? u / 0.15 : 1 - (u - 0.15) / 0.85) * tw;
      const x = (p.x - cx) * s, y = (p.y - cy) * s, r = (p.big ? 3.6 : 2.4) * s * (1 - u * 0.5), a2 = p.big ? a * 0.7 : a, gr = r * (p.big ? 4.5 : 3);
      ctx.strokeStyle = `rgba(${p.c},${a * 0.35})`; ctx.lineWidth = r * 0.8;         // 짧은 꼬리
      ctx.beginPath(); ctx.moveTo((p.px - cx) * s - p.vx * 0.05 * s, (p.py - cy) * s - p.vy * 0.05 * s); ctx.lineTo(x, y); ctx.stroke();
      const g = ctx.createRadialGradient(x, y, 0, x, y, gr);
      g.addColorStop(0, `rgba(${p.c},${a2})`); g.addColorStop(0.35, `rgba(${p.c},${a2 * 0.45})`); g.addColorStop(1, `rgba(${p.c},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, gr, 0, 7); ctx.fill();
    }
    ctx.restore();
  }
  const CLOUDY = {};
  function hasClouds(id) {   // 구름을 직접 칠해 움직이는 맵이면 예전 '옅은 구름 덮개'는 끔
    if (id in CLOUDY) return CLOUDY[id];
    return (CLOUDY[id] = typeof FXBAKE !== 'undefined' && !!FXBAKE[id] && FXBAKE[id].some(p => p[4] === 6));
  }
  function drawLamps(lamps, cx, cy, s) {
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    lamps.forEach(([x, y, r], i) => {
      const fl = 0.85 + 0.1 * Math.sin(S.t * 2.3 + i * 1.7) + 0.05 * Math.sin(S.t * 7.1 + i * 3.1);
      const sx = (x - cx) * s, sy = (y - cy) * s, rr = r * s * (0.95 + 0.05 * fl);
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, rr);
      const a = (S.st.tint ? 0.3 : 0.2) * fl;
      g.addColorStop(0, `rgba(255,200,110,${a})`); g.addColorStop(0.45, `rgba(255,170,80,${a * 0.4})`); g.addColorStop(1, 'rgba(255,160,70,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(sx, sy, rr, 0, 7); ctx.fill();
    });
    ctx.restore();
  }

  const DUST = [];
  function drawDust(k, W2S) {   // 달릴 때 발밑 흙먼지 (W2S는 draw 안에서 받아 옴)
    const h = S.hero;
    if (h.moving && h.running && S.map.type === 'side' && Math.random() < 0.35) DUST.push({ x: h.x - (h.dir === 'right' ? 14 : -14), y: h.y - 2, t: 0, r: 4 + Math.random() * 4 });
    for (let i = DUST.length - 1; i >= 0; i--) {
      const d = DUST[i]; d.t += 1 / 60; if (d.t > 0.6) { DUST.splice(i, 1); continue; }
      const [x, y] = W2S(d.x, d.y - d.t * 14), a = 0.28 * (1 - d.t / 0.6);
      ctx.fillStyle = `rgba(214,190,150,${a})`; ctx.beginPath(); ctx.arc(x, y, (d.r + d.t * 14) * k / 1.6, 0, Math.PI * 2); ctx.fill();
    }
  }
  function drawHero(sx, sy, k) {
    const h = S.hero;
    const sheet = meSheet();
    const fr = h.moving ? PATTERN[Math.floor(h.anim) % 4] : 1;
    const fw = sheet.width / 3, fh = sheet.height / 4;   // 시트 해상도와 상관없이 칸 크기 계산
    shadow(sx, sy, 22 * k, 8 * k);
    const dw = 96 * k, dh = 96 * k * fh / fw * breath(0, h.moving);
    ctx.imageSmoothingEnabled = dw < fw;           // 크게 그린 그림을 줄일 땐 부드럽게
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sheet, fr * fw, DIR_ROW[h.dir] * fh, fw, fh, Math.round(sx - dw / 2), Math.round(sy - dh + 2 * k), Math.round(dw), Math.round(dh));
    ctx.imageSmoothingEnabled = false;
  }
  function shadow(x, y, rx, ry) {   // 물감이 번진 듯한 부드러운 그림자
    ctx.save(); ctx.translate(x, y); ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, rx * 0.15, 0, 0, rx * 1.15);
    g.addColorStop(0, 'rgba(60,34,18,0.34)'); g.addColorStop(0.55, 'rgba(60,34,18,0.2)'); g.addColorStop(1, 'rgba(60,34,18,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, rx * 1.15, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  }
  // 숨쉬기 움직임은 뺌: 그림 높이가 1픽셀씩 바뀌며 떨리는 것처럼 보였음
  const breath = () => 1;
  const hop = id => { const h = S.hops && S.hops[id]; if (!h) return 0; const p = (S.t - h) / 0.32; if (p >= 1) { delete S.hops[id]; return 0; } return Math.sin(p * Math.PI); };
  const personH = (n, k) => n.sprite ? 92 * k * (n.look ? n.look.h || 1 : 1) : n.log ? 30 * k : n.dog ? 44 * k : 86 * k * (n.look.h || 1) * (n.look.crouch ? 0.62 : n.sit ? 0.72 : 1);

  // 임시 인물 그림 (도트 시트가 오면 교체)
  function drawNpc(n, x, y, k) {
    const spName = typeof n.sprite === 'function' ? n.sprite(S.st) : n.sprite;
    const sheet = spName && (IMG['npc:' + spName] || IMG['npc:' + (n.spriteFallback || '')]);
    if (sheet) {
      const fw = sheet.width / 3, fh = sheet.height / 4;
      const dir = S.npcDir[n.id] || n.dir || 'down';
      const moving = S.anims.some(a => a.id === n.id);
      const fr = moving ? PATTERN[Math.floor(S.t * 7) % 4] : 1;
      const hh = (n.spriteH && n.spriteH[spName]) || (n.look ? n.look.h || 1 : 1);
      const dh0 = 92 * k * hh / 0.96, dw = dh0 * fw / fh, dh = dh0 * breath(n.x * 0.013, moving), up = hop(n.id) * 9 * k;
      if (n.fire) drawFire(x + 0.5 * dw, y + 4 * k, k);
      shadow(x, y, 0.2 * dw * (1 - 0.25 * up / (9 * k || 1)), 0.06 * dw);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sheet, fr * fw, DIR_ROW[dir] * fh, fw, fh, Math.round(x - dw / 2), Math.round(y - dh + 4 * k - up), Math.round(dw), Math.round(dh));
      ctx.imageSmoothingEnabled = false;
      if (showMark(n)) placeMark('npc:' + n.id, x, y - dh * 0.97 - 6 * k, k);
      return;
    }
    const OL = '#3a2418';
    ctx.lineWidth = Math.max(1, 2.2 * k); ctx.strokeStyle = OL; ctx.lineJoin = 'round';
    const R = (x0, y0, w, h, r, c) => { ctx.fillStyle = c; ctx.beginPath(); ctx.roundRect(x0, y0, w, h, r); ctx.fill(); ctx.stroke(); };
    const C = (x0, y0, r, c) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x0, y0, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); };
    if (n.log && IMG['prop:logs']) {
      const im = IMG['prop:logs'], w = 70 * k, h = w * im.height / im.width;
      shadow(x, y, 28 * k, 7 * k); ctx.imageSmoothingEnabled = true;
      ctx.drawImage(im, x - w / 2, y - h * 0.95, w, h); ctx.imageSmoothingEnabled = false;
      if (showMark(n)) placeMark('npc:' + n.id, x, y - h - 6 * k, k); return;
    }
    if (n.log) {
      shadow(x, y, 26 * k, 7 * k);
      R(x - 26 * k, y - 16 * k, 52 * k, 16 * k, 7 * k, '#9a6a42');
      C(x + 22 * k, y - 8 * k, 7 * k, '#d8b07a');
      ctx.fillStyle = OL; ctx.fillRect(x - 12 * k, y - 11 * k, 14 * k, 1.5 * k);
      if (showMark(n)) placeMark('npc:' + n.id, x, y - 40 * k, k);
      return;
    }
    if (n.dog) {
      shadow(x, y, 24 * k, 7 * k);
      const b = Math.sin(S.t * 8) * 1.5 * k;
      R(x - 20 * k, y - 26 * k + b, 34 * k, 20 * k, 9 * k, '#c48a52');
      R(x - 16 * k, y - 8 * k, 6 * k, 8 * k, 2 * k, '#a8703e'); R(x + 6 * k, y - 8 * k, 6 * k, 8 * k, 2 * k, '#a8703e');
      C(x - 22 * k, y - 34 * k + b, 13 * k, '#d49a60');
      R(x - 36 * k, y - 40 * k + b, 8 * k, 16 * k, 4 * k, '#8a5a32');
      ctx.fillStyle = OL; ctx.beginPath(); ctx.arc(x - 27 * k, y - 36 * k + b, 1.8 * k, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.arc(x - 34 * k, y - 31 * k + b, 2.2 * k, 0, 7); ctx.fill();
      ctx.lineWidth = 3 * k; ctx.beginPath(); ctx.moveTo(x + 14 * k, y - 22 * k); ctx.lineTo(x + 22 * k, y - 32 * k + Math.sin(S.t * 14) * 4 * k); ctx.stroke();
      return;
    }
    const L = n.look, T = personH(n, k);
    if (n.fire) drawFire(x + 46 * k, y + 4 * k, k);
    shadow(x, y, 20 * k * (L.h || 1), 7 * k);
    const hr = T * (L.crouch ? 0.3 : 0.21);           // 머리 반지름
    const headY = y - T + hr;
    const bodyTop = headY + hr * 0.75, bodyBot = y - T * (n.sit || L.crouch ? 0.04 : 0.17);
    const bw = T * (L.crouch ? 0.5 : 0.36);
    // 다리
    if (!n.sit && !L.crouch) { R(x - bw * 0.36, bodyBot - 2 * k, bw * 0.26, y - bodyBot, 2 * k, L.bottom); R(x + bw * 0.1, bodyBot - 2 * k, bw * 0.26, y - bodyBot, 2 * k, L.bottom); }
    else R(x - bw * 0.5, bodyBot - 6 * k, bw * 1.25, 8 * k, 3 * k, L.bottom);
    // 몸
    R(x - bw / 2, bodyTop, bw, bodyBot - bodyTop, bw * 0.3, L.top);
    if (L.apron) R(x - bw * 0.32, bodyTop + (bodyBot - bodyTop) * 0.35, bw * 0.64, (bodyBot - bodyTop) * 0.62, 3 * k, '#f6f0e4');
    // 긴 머리 (뒤)
    if (L.long) R(x - hr * 1.05, headY - hr * 0.2, hr * 2.1, hr * 1.7, hr * 0.6, L.hair);
    // 얼굴
    C(x, headY, hr, L.skin);
    // 머리카락
    ctx.fillStyle = L.hair; ctx.beginPath(); ctx.arc(x, headY, hr, Math.PI * 1.02, Math.PI * 1.98); ctx.closePath(); ctx.fill(); ctx.stroke();
    if (L.beard) { ctx.fillStyle = L.hair; ctx.beginPath(); ctx.arc(x, headY + hr * 0.25, hr * 0.75, 0.15 * Math.PI, 0.85 * Math.PI); ctx.fill(); }
    // 눈
    ctx.fillStyle = OL;
    const ey = headY + hr * 0.12, ex = hr * 0.38;
    ctx.fillRect(x - ex - k, ey, 2.4 * k, 4 * k); ctx.fillRect(x + ex - k, ey, 2.4 * k, 4 * k);
    if (L.glasses) { ctx.lineWidth = 1.4 * k; ctx.beginPath(); ctx.arc(x - ex, ey + 2 * k, 5 * k, 0, 7); ctx.moveTo(x + ex + 5 * k, ey + 2 * k); ctx.arc(x + ex, ey + 2 * k, 5 * k, 0, 7); ctx.stroke(); ctx.lineWidth = Math.max(1, 2.2 * k); }
    ctx.fillStyle = 'rgba(236,140,120,.6)'; ctx.fillRect(x - ex * 1.7, ey + 6 * k, 5 * k, 2.5 * k); ctx.fillRect(x + ex * 1.7 - 5 * k, ey + 6 * k, 5 * k, 2.5 * k);
    // 모자
    if (L.hat) { R(x - hr * 1.35, headY - hr * 0.55, hr * 2.7, hr * 0.32, hr * 0.15, L.hat); R(x - hr * 0.8, headY - hr * 1.25, hr * 1.6, hr * 0.8, hr * 0.3, L.hat); }
    if (showMark(n)) placeMark('npc:' + n.id, x, y - T - 14 * k, k);
  }
  // ---- 느낌표 위치: 기본 위치 + (편집기로 옮긴 만큼, 월드 좌표) ----
  const MK_KEY = 'whoami-markpos';
  const MK = { hits: [], drag: null, user: (() => { if (!MARKED) return {}; try { return JSON.parse(localStorage.getItem(MK_KEY)) || {}; } catch (e) { return {}; } })() };
  const MARKS_BAKED = typeof MARKPOS !== 'undefined' ? MARKPOS : {};
  function markOff(key) { const u = MK.user[S.mapId + '|' + key] || MK.user[key]; return u || MARKS_BAKED[key] || [0, 0]; }
  function showMark(n) { return !!n.mark && (MARKED || n.mark(S.st)); }
  function placeMark(key, sx, sy, k, clamp) {
    const o = markOff(key), s = S.scale;
    let X = sx + o[0] * s, Y = sy + o[1] * s;
    if (clamp && !MARKED) { X = Math.max(24 * k, Math.min(canvas.width - 24 * k, X)); Y = Math.max(44 * k, Math.min(canvas.height - 8 * k, Y)); }
    MK.hits.push({ key, sx, sy, X, Y, k });
    mark(X, Y, k);
    if (MARKED) {
      const moved = !!(MK.user[key]);
      ctx.save(); ctx.font = `700 ${Math.round(12 * DPR)}px sans-serif`; ctx.textAlign = 'center';
      ctx.fillStyle = moved ? '#2a7a3a' : 'rgba(60,30,10,.75)'; ctx.fillText(moved ? '옮김' : key.replace(/^npc:/, ''), X, Y + 14 * DPR);
      if (MK.drag && MK.drag.key === key) { ctx.strokeStyle = '#e0603a'; ctx.lineWidth = 2 * DPR; ctx.beginPath(); ctx.arc(X, Y - 18 * k, 22 * k, 0, 7); ctx.stroke(); }
      ctx.restore();
    }
  }
  function mark(x, y, k) {   // 이야기가 이어지는 곳: 노란 말풍선 '!'
    const b = Math.sin(S.t * 4.5) * 3 * k, sc = 1 + Math.max(0, Math.sin(S.t * 4.5 + 1.2)) * 0.06;
    ctx.save(); ctx.translate(x, y + b); ctx.scale(sc, sc);
    const w = 20 * k, h = 24 * k;
    ctx.fillStyle = 'rgba(60,30,10,.22)'; ctx.beginPath(); ctx.roundRect(-w / 2 + 1.5 * k, -h - 6 * k + 2 * k, w, h, 7 * k); ctx.fill();
    ctx.fillStyle = '#ffd25a'; ctx.strokeStyle = '#6b4630'; ctx.lineWidth = 2 * k; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.roundRect(-w / 2, -h - 6 * k, w, h, 7 * k); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-4 * k, -6.5 * k); ctx.lineTo(0, 0); ctx.lineTo(4 * k, -6.5 * k); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-4 * k, -6 * k); ctx.lineTo(0, 0); ctx.lineTo(4 * k, -6 * k); ctx.stroke();
    ctx.fillStyle = '#6b4630';
    ctx.beginPath(); ctx.roundRect(-1.9 * k, -h - 1.5 * k, 3.8 * k, 11 * k, 1.9 * k); ctx.fill();
    ctx.beginPath(); ctx.arc(0, -10.8 * k, 2.1 * k, 0, 7); ctx.fill();
    ctx.restore();
  }
  function dots(x, y, k, a) {   // 말 걸 수 있는 사람: 작은 '…' 말풍선
    ctx.save(); ctx.globalAlpha = 0.85 * a;
    const w = 26 * k, h = 14 * k, yy = y - h - 4 * k + Math.sin(S.t * 2.2 + x) * 1.2 * k;
    ctx.fillStyle = '#fffaf0'; ctx.strokeStyle = 'rgba(107,70,48,.75)'; ctx.lineWidth = 1.5 * k;
    ctx.beginPath(); ctx.roundRect(x - w / 2, yy, w, h, 7 * k); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#6b4630';
    for (let i = -1; i <= 1; i++) { const on = Math.floor(S.t * 3) % 3 === i + 1; ctx.beginPath(); ctx.arc(x + i * 6.5 * k, yy + h / 2, (on ? 2.1 : 1.6) * k, 0, 7); ctx.fill(); }
    ctx.restore();
  }
  function promptAt(x, y, key, text) {   // 종이 이름표 + 키 표시
    const touch = document.body.classList.contains('touch');
    const fs = Math.round(16 * DPR), ks = Math.round(12 * DPR), pad = fs * 0.6;
    ctx.save(); ctx.textBaseline = 'middle';
    ctx.font = `700 ${ks}px "Gowun Dodum", sans-serif`;
    const kw = touch ? 0 : Math.max(ctx.measureText(key).width + ks * 0.9, ks * 1.7);
    ctx.font = `700 ${fs}px "Gowun Dodum", sans-serif`;
    const tw = ctx.measureText(text).width, gap = kw ? fs * 0.45 : 0;
    const w = pad * 2 + kw + gap + tw, h = fs * 2, x0 = x - w / 2, y0 = y - h - 7 * DPR + Math.sin(S.t * 3) * 1.5 * DPR;
    ctx.fillStyle = 'rgba(40,20,10,.2)'; ctx.beginPath(); ctx.roundRect(x0 + 2 * DPR, y0 + 3 * DPR, w, h, 9 * DPR); ctx.fill();
    ctx.fillStyle = '#fbf3e2'; ctx.strokeStyle = '#6b4630'; ctx.lineWidth = 2 * DPR; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.roundRect(x0, y0, w, h, 9 * DPR); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - 6 * DPR, y0 + h - 1); ctx.lineTo(x, y0 + h + 7 * DPR); ctx.lineTo(x + 6 * DPR, y0 + h - 1); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 6 * DPR, y0 + h); ctx.lineTo(x, y0 + h + 7 * DPR); ctx.lineTo(x + 6 * DPR, y0 + h); ctx.stroke();
    if (kw) {
      const kx = x0 + pad, kh = ks * 1.75, ky = y0 + (h - kh) / 2 - DPR;
      ctx.fillStyle = '#6b4630'; ctx.beginPath(); ctx.roundRect(kx, ky + 2.5 * DPR, kw, kh, 5 * DPR); ctx.fill();
      ctx.fillStyle = '#fffaf0'; ctx.lineWidth = 1.5 * DPR; ctx.beginPath(); ctx.roundRect(kx, ky, kw, kh, 5 * DPR); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#3a2a20'; ctx.font = `700 ${ks}px "Gowun Dodum", sans-serif`; ctx.textAlign = 'center';
      ctx.fillText(key, kx + kw / 2, ky + kh / 2 + DPR * 0.5);
    }
    ctx.fillStyle = '#3a2a20'; ctx.font = `700 ${fs}px "Gowun Dodum", sans-serif`; ctx.textAlign = 'left';
    ctx.fillText(text, x0 + pad + kw + gap, y0 + h / 2 + DPR);
    ctx.restore();
  }
  function npcTop(n, k) {   // 머리 꼭대기까지 높이 (화면 픽셀)
    const spName = typeof n.sprite === 'function' ? n.sprite(S.st) : n.sprite;
    const sheet = spName && (IMG['npc:' + spName] || IMG['npc:' + (n.spriteFallback || '')]);
    if (sheet) { const hh = (n.spriteH && n.spriteH[spName]) || (n.look ? n.look.h || 1 : 1); return 92 * k * hh / 0.96 * 0.95; }
    return personH(n, k);
  }
  function drawFire(x, y, k) {
    const im = IMG['prop:campfire'];
    if (im) { const w = 110 * k, h = w * im.height / im.width; ctx.imageSmoothingEnabled = true;
      const L = IMG['cf:base'] && IMG['cf:flame'] && IMG['cf:front'] && IMG['cf:smoke'];
      if (FXON && L) {   // 불꽃만 따로 일렁이게: 바탕 → 불꽃 → 앞쪽 통나무 → 연기
        const ox = x - w / 2, oy = y - h * 0.92, sc = w / im.width, t = S.t;
        ctx.drawImage(IMG['cf:base'], ox, oy, w, h);
        const n = 0.55 * Math.sin(t * 5.2) + 0.3 * Math.sin(t * 8.3 + 1) + 0.15 * Math.sin(t * 13.1 + 2);
        const piece = (img, px, py, sx, sy, shear, alpha) => {
          ctx.save(); ctx.globalAlpha = alpha; ctx.translate(ox + px * sc, oy + py * sc);
          ctx.transform(sx, 0, shear, sy, 0, 0); ctx.drawImage(img, -px * sc, -py * sc, w, h); ctx.restore(); };
        const shear = 0.025 * Math.sin(t * 2.7) + 0.012 * Math.sin(t * 6.1 + 0.7);
        piece(IMG['cf:flame'], 192, 300, 1 - 0.015 * n, 1 + 0.045 * n, shear, 1);
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        piece(IMG['cf:flame'], 192, 300, 1.01, 1 + 0.05 * n, shear, 0.06 + 0.05 * Math.max(0, n));
        ctx.restore();
        ctx.drawImage(IMG['cf:front'], ox, oy, w, h);
        piece(IMG['cf:smoke'], 212, 185, 1, 1 + 0.06 * Math.sin(t * 0.7), 0.06 * Math.sin(t * 0.7) + 0.02 * Math.sin(t * 1.6), 0.75 + 0.15 * Math.sin(t * 0.5));
      } else ctx.drawImage(im, x - w / 2, y - h * 0.92, w, h);
      ctx.imageSmoothingEnabled = false;
      if (FXON) {   // 불티가 올라가고 불빛이 일렁
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        const fl = 0.8 + 0.2 * Math.sin(S.t * 9) * Math.sin(S.t * 5.3);
        const g = ctx.createRadialGradient(x, y - h * 0.35, 0, x, y - h * 0.35, w * 1.6);
        g.addColorStop(0, `rgba(255,170,70,${0.22 * fl})`); g.addColorStop(1, 'rgba(255,140,50,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y - h * 0.35, w * 1.6, 0, 7); ctx.fill();
        for (let i = 0; i < 7; i++) {
          const ph = (S.t * (0.45 + i * 0.07) + i * 0.37) % 1;
          const ex = x + Math.sin(i * 12.9 + S.t * 2 + ph * 4) * w * 0.18 * (1 + ph), ey = y - h * 0.5 - ph * h * 1.6;
          ctx.fillStyle = `rgba(255,${180 + i * 8},90,${(1 - ph) * 0.9})`;
          ctx.beginPath(); ctx.arc(ex, ey, (1.6 - ph) * k * 1.6, 0, 7); ctx.fill();
        }
        ctx.restore();
      }
      return; }
    ctx.fillStyle = '#5a4030'; ctx.fillRect(x - 16 * k, y - 4 * k, 32 * k, 6 * k);
    const f = t => Math.sin(S.t * 12 + t) * 3 * k;
    [['#e8582e', 16, 26], ['#f59a3a', 11, 19], ['#ffe08a', 6, 11]].forEach(([c, w, h], i) => {
      ctx.fillStyle = c; ctx.beginPath();
      ctx.moveTo(x - w * k, y - 2 * k); ctx.quadraticCurveTo(x - w * 0.6 * k, y - h * 0.6 * k, x + f(i), y - h * k);
      ctx.quadraticCurveTo(x + w * 0.6 * k, y - h * 0.6 * k, x + w * k, y - 2 * k); ctx.fill();
    });
  }

  let nudgeT = 0;
  function nudge(t) { if (S.t - nudgeT > 2) { nudgeT = S.t; toast(t); } }

  // ---------------- ui ----------------
  // 왼쪽 위 목표 카드: 바뀔 때 체크 → 새 목표가 스르륵
  S.goalText = '';
  let goalT;
  function setGoal(t) {
    const el = $('goal'), old = S.goalText;
    S.goalText = t || '';
    clearTimeout(goalT);
    const show = () => { el.className = 'new'; el.innerHTML = '<span class="tick">✓</span>'; el.append(S.goalText); el.hidden = !S.goalText; };
    if (old && t !== old && !el.hidden && S.started) {
      el.className = 'done'; burst(false);
      goalT = setTimeout(show, 950);
    } else show();
  }
  const STEP_MAX = 12;
  function updateProgress() {
    const p = Math.min(1, S.st.step / STEP_MAX);
    $('prog-bar').firstElementChild.style.width = (p * 100).toFixed(1) + '%';
    $('prog-n').textContent = `이야기 ${Math.round(p * 100)}%`;
  }
  let bannerT;
  function showBanner(name) {
    if (EDIT || !S.started) return;
    const b = $('banner'); $('banner-name').textContent = name;
    b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
  }
  function showHud() { $('hud').hidden = false; $('topr').hidden = false; updateProgress(); }

  // ---------------- 도움말 (튜토리얼) ----------------
  const K = t => `<span class="key">${t}</span>`, BANG = '<span class="bang">!</span>';
  const TUT = [
    { ic: '👣', desk: `${K('←')}${K('→')}${K('↑')}${K('↓')} 또는 ${K('WASD')} 로 걸어 보세요`, touch: '화면 왼쪽 아래를 누른 채 손가락을 <b>밀어서</b> 걸어 보세요' },
    { ic: '💨', desk: `${K('Shift')} 를 누른 채 걸으면 <b>달릴</b> 수 있어요`, touch: '<b>달리기</b> 버튼을 누른 채 걸어 보세요' },
    { ic: '💬', desk: `${BANG} 가 뜬 사람 가까이에서 ${K('Space')} 로 말을 걸어요`, touch: `${BANG} 가 뜬 사람 가까이에서 <b>말걸기</b> 버튼을 눌러요` },
    { ic: '☰', desk: `${K('Tab')} 을 누르면 잠시 멈추고, 조작법·소리를 바꿀 수 있어요`, touch: '오른쪽 위 <b>☰</b> 버튼으로 잠시 멈출 수 있어요', auto: 7 },
  ];
  const NOTE_TIP = { ic: '📒', desk: `${K('N')} 키나 오른쪽 위 📒 버튼으로 수첩을 펼쳐 볼 수 있어요`, touch: '오른쪽 위 📒 버튼으로 수첩을 펼쳐 볼 수 있어요', auto: 9, note: true };
  const TU = { cur: null, acc: 0, seen: 0, closing: false, lx: 0, ly: 0, notePending: false };
  function tutCurrent() {
    if (S.st.tut !== undefined && S.st.tut < TUT.length) return TUT[S.st.tut];
    if (TU.notePending && !S.st.tutNote) return NOTE_TIP;
    return null;
  }
  function tutResume() { if (S.st.tut === undefined) S.st.tut = TUT.length; if (!$('btn-note').hidden) S.st.tutNote = true; }
  function tutNote() { TU.notePending = true; }
  function tutShow(t) {
    TU.cur = t; TU.acc = 0; TU.seen = 0; TU.closing = false; TU.lx = S.hero.x; TU.ly = S.hero.y;
    const touch = document.body.classList.contains('touch');
    $('tip').className = 'paper'; $('tip').querySelector('.ic').textContent = t.ic;
    $('tip-step').textContent = t.note ? '새 기능' : `도움말 ${S.st.tut + 1} / ${TUT.length}`;
    $('tip-text').innerHTML = touch ? t.touch : t.desk;
    $('tip').hidden = false;
  }
  function tutDone(silent) {
    const t = TU.cur; if (!t || TU.closing) return;
    TU.closing = true;
    if (!silent) { $('tip').classList.add('ok'); $('tip').querySelector('.ic').textContent = '✓'; playSfx('click', 0.4); }
    setTimeout(() => {
      if (t.note) S.st.tutNote = true; else S.st.tut++;
      TU.cur = null; TU.closing = false; $('tip').hidden = true; save();
    }, silent ? 0 : 950);
  }
  function tutEvent(ev) {
    const t = tutCurrent(); if (!t) return;
    if ((ev === 'talk' && t === TUT[2]) || (ev === 'pause' && t === TUT[3]) || (ev === 'note' && t === NOTE_TIP)) {
      if (TU.cur === t) tutDone(ev !== 'pause'); else { if (t.note) S.st.tutNote = true; else S.st.tut++; }
    }
  }
  function tutUpdate(dt) {
    const t = tutCurrent();
    const idle = !S.dialog && !S.overlay && !S.busy && !S.fading && !S.paused;
    if (!t || !idle) { if (TU.cur && !TU.closing) { $('tip').hidden = true; TU.cur = null; } return; }
    if (TU.cur !== t) { if (!TU.closing) tutShow(t); return; }
    if (TU.closing) return;
    const h = S.hero;
    TU.seen += dt;
    if (t === TUT[0]) { TU.acc += Math.hypot(h.x - TU.lx, h.y - TU.ly); if (TU.acc > 180) tutDone(); }
    if (t === TUT[1] && keys.run && h.moving) { TU.acc += dt; if (TU.acc > 0.7) tutDone(); }
    if (t.auto && TU.seen > t.auto) tutDone();
    TU.lx = h.x; TU.ly = h.y;
  }

  // ---------------- 잠시 멈춤 ----------------
  S.paused = false;
  let pauseSel = 0;
  const pauseBtns = () => [...document.querySelectorAll($('help').hidden ? '#pause-main .pbtn' : '#help .pbtn')].filter(b => !b.hidden);
  function markPause() { pauseBtns().forEach((b, i) => b.classList.toggle('sel', i === pauseSel)); }
  function setPause(on) {
    if (on === S.paused || !S.started || S.st.ended) return;
    S.paused = on;
    $('pause').hidden = !on; $('help').hidden = true; $('pause-main').hidden = false; $('vol-panel').hidden = true;
    document.querySelector('[data-p=note]').hidden = $('btn-note').hidden;
    pauseSel = 0; markPause();
    for (const k in keys) keys[k] = false;
    if (MUSIC.cur) fadeTo(MUSIC.cur, Math.min(1, bgmLevel()), 0.35);
    playSfx('click', 0.35);
    if (on) tutEvent('pause');
  }
  function pauseAction(p) {
    if (p === 'resume') { setPause(false); ensureFull(); }
    else if (p === 'note') { setPause(false); if (!S.busy && !S.dialog && !S.overlay) run(() => openNotebook(null)); }
    else if (p === 'help') { $('help').hidden = false; $('pause-main').hidden = true; pauseSel = 0; markPause(); }
    else if (p === 'back') { $('help').hidden = true; $('pause-main').hidden = false; pauseSel = 2; markPause(); }
    else if (p === 'title') { save(); location.reload(); }
    else if (p === 'full') toggleFull();
  }
  document.querySelectorAll('[data-p]').forEach(b => b.onclick = e => { e.stopPropagation(); pauseAction(b.dataset.p); });
  $('pause').addEventListener('pointerdown', e => { if (e.target === $('pause')) setPause(false); });
  $('btn-pause').onclick = e => { e.stopPropagation(); setPause(!S.paused); };
  $('btn-full').onclick = e => { e.stopPropagation(); toggleFull(); };
  function stepPause() {
    const bs = pauseBtns();
    if (take('down')) { pauseSel = (pauseSel + 1) % bs.length; markPause(); playSfx('click', 0.2); }
    if (take('up')) { pauseSel = (pauseSel + bs.length - 1) % bs.length; markPause(); playSfx('click', 0.2); }
    if (take('ok') && bs[pauseSel]) pauseAction(bs[pauseSel].dataset.p);
  }
  let toastT;
  // ================= 미니 게임: 꾹 누르기 · 타이밍 · 연타 =================
  //  실패는 없음 — 잘하면 결과(대사)가 더 좋아질 뿐
  const MINI_INFO = {
    courage: { mp: '<b>1P·2P 둘 다</b> 꾹 누르고 버텨요 · 한 명이라도 떼면 물러나요', title: '용기를 내요!', desk: `${'<span class="key">Space</span>'} 를 꾹 누르고 버텨요 · 강아지가 짖어도 떼지 말아요`, touch: '<b>말걸기</b> 버튼을 꾹 누르고 버텨요' },
    greet: { mp: '동그라미가 가운데 원에 닿을 때 <b>둘 다</b> 눌러요 · 둘이 맞을수록 큰 목소리!', title: '먼저 인사해요!', desk: `줄어드는 동그라미가 가운데 원에 닿을 때 ${'<span class="key">Space</span>'}`, touch: '동그라미가 가운데 원에 닿을 때 화면을 눌러요' },
    blow: { mp: '<b>둘이 같이</b> 여러 번 눌러 호호 불어요', title: '앗 뜨거! 호호~', desk: `${'<span class="key">Space</span>'} 를 여러 번 눌러 호호 불어요`, touch: '화면을 여러 번 눌러 호호 불어요' },
    lift: { mp: '<b style="color:#5f8a3a">1P</b>와 <b style="color:#3f6fb0">2P</b>가 <b>번갈아</b> 눌러요 (아무 키나·화면 아무 데나)', title: '영차! 영차!', desk: `${'<span class="key">A</span>'} ${'<span class="key">D</span>'} 를 번갈아 빠르게 눌러 들어 올려요 (← → 도 돼요)`, touch: '화면 <b>왼쪽 · 오른쪽</b>을 번갈아 빠르게 눌러요' },
  };
  const mcv = $('mini-cv'), mctx = mcv.getContext('2d');
  let MINION = true;
  try { MINION = localStorage.getItem('whoami-mini') !== '0'; } catch (e) {}
  // 인사 동그라미: 목표(30)에 닿은 뒤에도 조금 더 줄어들다 다시 커짐 — 닿는 순간 바로 사라져서 늦게 누르면 늘 실패하던 문제 해결
  const RING_R = u => 160 - 175 * u;   // u 0→1: 160 → -15 (30에 닿는 때는 u≈0.74)
  function startMini(type, opt) {
    if (!MINION && !MINION_FORCE) return Promise.resolve(type === 'blow' ? 'great' : 'good');   // 끈 경우: 원래 이야기대로
    if (MP.on && !S.vs) return mpCall(type, opt).then(j => startMini0(type, opt, j));   // 친구를 불러서 같이
    return startMini0(type, opt, false);
  }
  function startMini0(type, opt, duo) {
    return new Promise(res => {
      const I = MINI_INFO[type], touch = document.body.classList.contains('touch');
      $('mini-title').textContent = opt.title || I.title;
      $('mini-hint').innerHTML = duo ? I.mp : touch ? I.touch : I.desk;
      $('mini').hidden = false; MP.rin = { tap: 0, hold: false, L: 0, R: 0 };
      for (const k in pressed) pressed[k] = false;
      let MS = null;
      const done = r => {   // 결과를 기록해 두었다가 엔딩의 '오늘의 나'에서 별로 보여 줌
        const rec = S.st.rec || (S.st.rec = {});
        const M = MS, J2 = j => j === 3 ? 'great' : j === 2 ? 'good' : 'soft';
        let r1 = r, r2 = r;
        if (M && M.mp && type === 'greet') { r1 = J2(M.ja); r2 = J2(M.jb); }   // 인사는 각자 맞힌 대로
        if (type === 'greet' || type === 'lift') (rec[type] = rec[type] || []).push(r1); else rec[type] = r1;
        if (M && M.mp) NET.send('mend', { r: r2, title: $('mini-title').textContent });   // 같이 한 친구 화면도 닫음
        res(r);
      };
      S.mini = MS = { type, opt, res: done, t: 0, g: 0, started: false, flinch: 0, held: false, nextBark: 1.3, bark: 0, ring: 0, loops: 0, heat: 1, pops: [], done: null, doneT: 0, word: '', next: null, slips: 0, lean: 0, hit: 0, mp: !!duo, pa: myP(), pb: myP() === 1 ? 2 : 1, ja: null, jb: null };
    });
  }
  $('mini').addEventListener('pointerdown', e => {
    e.preventDefault();
    if (S.mini && S.mini.type === 'lift') { const r = $('mini').getBoundingClientRect(); pressed[e.clientX < r.left + r.width / 2 ? 'left' : 'right'] = true; return; }
    if (!keys.ok) pressed.ok = true; keys.ok = true;
  });
  addEventListener('pointerup', () => { if (S.mini) keys.ok = false; });
  function finishMini(result, word) {
    const M = S.mini; if (M.done !== null) return;
    M.done = result; M.word = word; M.doneT = 0;
    const stars = { great: 3, good: 2, soft: 1 }[result] || (result === true ? 3 : 1);
    MP.lastScore = M.score = stars * 100 + Math.round(M.type === 'greet' ? Math.max(0, 40 - (M.err === undefined ? 40 : M.err)) : Math.max(0, 60 - M.t * 6));
    playSfx('chime', 0.5);
  }
  function stepMini(dt) {
    const M = S.mini; M.t += dt;
    const tap = take('ok');
    if (!M.armed && tap) { M.armed = true; M.armTap = true; }   // 꾹 누르기: 대사 넘기던 손가락이 아니라, 새로 누른 것부터
    let hold = M.armed && !!keys.ok;
    // 친구와 하기: 2P가 누른 것 (방장 쪽에서 합침)
    const R2 = MP.rin, rt = M.mp ? R2.tap + R2.L + R2.R : 0; if (M.mp) { R2.tap = R2.L = R2.R = 0; }
    if (M.mp && M.type === 'courage') { M.h1 = hold; M.h2 = R2.hold; hold = hold && R2.hold; }
    if (M.done !== null) {   // 결과 잠깐 보여 주고 닫기
      M.doneT += dt; drawMini();
      if (M.doneT > 1.0) { $('mini').hidden = true; S.mini = null; keys.ok = false; pressed.ok = false; M.res(M.done); }
      return;
    }
    if (M.type === 'courage') {
      if (hold) M.started = true;
      if (M.started && M.held && !hold) M.flinch++;
      M.held = hold;
      M.nextBark -= dt; M.bark = Math.max(0, M.bark - dt);
      if (M.started && M.nextBark <= 0) { M.bark = 0.55; M.nextBark = 1.3 + Math.random() * 0.9; playSfx('bark', 0.4);
        const el = $('mini'); el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }
      if (hold) M.g += (M.bark > 0 ? 0.08 : 0.3) * dt; else if (M.started) M.g = Math.max(0, M.g - 0.2 * dt);
      if (M.g >= 1) finishMini(M.flinch === 0 ? 'great' : M.flinch <= 2 ? 'good' : 'soft', M.flinch === 0 ? '한 번도 물러서지 않았어요!' : '후들후들… 그래도 해냈어요!');
      else if (M.t > 16) { M.g = 1; finishMini('soft', '조금 무서웠지만… 한 걸음!'); }
    } else if (M.type === 'greet') {
      const P = 1.5; M.ring += dt / P;
      if (M.ring >= 1) { M.ring -= 1; M.loops++; }
      const judge = () => { const e = Math.abs(RING_R(M.ring) - 30); return e < 12 ? 3 : e < 28 ? 2 : 1; };
      if (M.mp) {   // 둘이 각자 한 번씩: 두 사람 점수의 평균
        if (tap && M.ja === null) { M.ja = judge(); playSfx('click', 0.25); }
        if (rt && M.jb === null) { M.jb = judge(); playSfx('click', 0.25); }
        if (M.loops >= 4) { if (M.ja === null) M.ja = 1; if (M.jb === null) M.jb = 1; }
        if (M.ja !== null && M.jb !== null) { const a = (M.ja + M.jb) / 2;
          if (a >= 2.75) finishMini('great', '둘이 같이 큰 목소리로!'); else if (a >= 1.75) finishMini('good', '좋아요! 둘이 함께!'); else finishMini('soft', '둘 다 조금 작은 목소리로…'); }
      } else
      if (tap) {   // 누르는 첫 번에 바로 판정 (예전엔 첫 번째 누름이 '준비'로만 쓰여서 늘 작은 목소리가 됐음)
        const r = RING_R(M.ring), err = Math.abs(r - 30); M.err = err;
        if (err < 12) finishMini('great', '완벽해요! 큰 목소리로!');
        else if (err < 28) finishMini('good', '좋아요!');
        else finishMini('soft', '조금 작은 목소리로…');
      } else if (M.loops >= 4) finishMini('soft', '조금 작은 목소리로…');
    } else if (M.type === 'blow') {
      for (let n = (tap ? 1 : 0) + rt; n > 0; n--) { M.heat -= M.mp ? 0.06 : 0.085; M.pops.push({ t: 0, x: 0.3 + Math.random() * 0.4 }); playSfx('click', 0.25); }
      M.heat = Math.min(1, M.heat + 0.07 * dt);
      M.pops.forEach(p => p.t += dt); M.pops = M.pops.filter(p => p.t < 0.6);
      if (M.heat <= 0) finishMini(M.t < 3.2 ? 'great' : M.t < 5.5 ? 'good' : 'soft', M.t < 3.2 ? '후후~ 금방 식었어요!' : '이제 먹을 수 있어요!');
      else if (M.t > 9) { M.heat = 0; finishMini('soft', '조금 뜨겁지만… 앗뜨!'); }
    } else if (M.type === 'lift') {
      // A·D(←·→)를 번갈아 누르기: 맞게 번갈면 올라가고, 같은 쪽을 또 누르면 휘청
      let L = take('left'), Rr = take('right'); const okTap = tap;
      if (M.mp) { L = L || Rr || okTap; Rr = rt > 0; }   // 친구와: 1P 아무 키 = 왼쪽, 2P 아무 키 = 오른쪽
      for (const side of [L && 'L', Rr && 'R'].filter(Boolean)) {
        if (!M.started) { M.started = true; M.t0 = M.t; playSfx('logs', 0.2); }
        if (M.next && side !== M.next) { M.slips++; M.g = Math.max(0, M.g - 0.04); M.hit = -0.3; }
        else { M.g += 0.08; M.hit = 0.25; M.lean = side === 'L' ? -1 : 1; M.next = side === 'L' ? 'R' : 'L'; playSfx('click', 0.18); }
      }
      if (M.started) M.g = Math.max(0, M.g - 0.1 * dt);
      M.hit = M.hit > 0 ? Math.max(0, M.hit - dt) : Math.min(0, M.hit + dt);
      const tt = M.started ? M.t - M.t0 : 0;
      if (M.g >= 1) finishMini(tt < 3.2 && M.slips <= 1 ? 'great' : tt < 5.5 ? 'good' : 'soft', tt < 3.2 && M.slips <= 1 ? '영차! 번쩍 들었다!' : tt < 5.5 ? '영차, 들었다!' : '끙차… 겨우 들었다!');
      else if (M.t > 14) { M.g = 1; finishMini('soft', '끙차… 겨우 들었다!'); }
    }
    drawMini();
  }
  // 미니 게임 그림: 게임 속 실제 캐릭터·소품 그림으로 작은 장면을 그림 (캔버스 600×260 기준, 2배 해상도)
  function drawMini() {
    const M = S.mini, c = mctx, W = 600, H = 260, t = M.t;
    c.setTransform(2, 0, 0, 2, 0, 0); c.clearRect(0, 0, W, H);
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    // 배경: 수채 느낌 하늘 + 땅
    const sky = c.createLinearGradient(0, 0, 0, H);
    const pal = { courage: ['#f6e7c8', '#f2d8a6'], greet: ['#fbefd6', '#f3dcb0'], blow: ['#e9f1f6', '#f3e3bf'], lift: ['#eef3dc', '#e3d6a8'] }[M.type];
    sky.addColorStop(0, pal[0]); sky.addColorStop(1, pal[1]); c.fillStyle = sky; c.fillRect(0, 0, W, H);
    c.fillStyle = 'rgba(160,120,70,.16)'; c.beginPath(); c.ellipse(W / 2, H + 40, W * 0.7, 90, 0, 0, 7); c.fill();
    const frame = (img, col, row, x, foot, h, alpha = 1, flip = false) => {   // 시트 한 칸을 발끝 기준으로
      if (!img) return; const fw = img.width / 3, fh = img.height / 4, w = h * fw / fh;
      c.save(); c.globalAlpha = alpha; c.translate(x, foot); if (flip) c.scale(-1, 1);
      c.fillStyle = 'rgba(60,35,20,.18)'; c.beginPath(); c.ellipse(0, 0, w * 0.28, 6, 0, 0, 7); c.fill();
      c.drawImage(img, col * fw, row * fh, fw, fh, -w / 2, -h, w, h); c.restore();
    };
    const heroImg = meSheet();
    const label = (txt, x, y, size, col = '#6b4630') => { c.font = `700 ${size}px "Gaegu", "Gowun Dodum", sans-serif`;
      c.lineWidth = 5; c.strokeStyle = '#fffaf0'; c.strokeText(txt, x, y); c.fillStyle = col; c.fillText(txt, x, y); };
    const gauge = (x, y, w, v, col, icon) => {   // 종이 라벨 모양 막대
      const h = 18; v = Math.max(0, Math.min(1, v));
      c.fillStyle = '#fffaf0'; c.strokeStyle = 'rgba(107,70,48,.7)'; c.lineWidth = 2;
      c.beginPath(); c.roundRect(x, y, w, h, 9); c.fill(); c.stroke();
      c.fillStyle = col; c.beginPath(); c.roundRect(x + 3, y + 3, Math.max(12, (w - 6) * v), h - 6, 6); c.fill();
      if (icon) icon(x + (w - 6) * v + 3, y + h / 2);
    };
    const heart = (x, y, r, col = '#e2574c') => { c.save(); c.translate(x, y); c.fillStyle = col; c.strokeStyle = '#fffaf0'; c.lineWidth = 2;
      c.beginPath(); c.moveTo(0, r * 0.9); c.bezierCurveTo(-r * 1.4, -r * 0.2, -r * 0.6, -r * 1.2, 0, -r * 0.4);
      c.bezierCurveTo(r * 0.6, -r * 1.2, r * 1.4, -r * 0.2, 0, r * 0.9); c.fill(); c.stroke(); c.restore(); };

    if (M.type === 'courage') {
      const scared = M.started && !M.held, bark = M.bark > 0;
      const hx = 150 + 120 * Math.min(1, M.g), shake = (scared || bark) ? Math.sin(t * 60) * 2.5 : 0;
      frame(IMG['npc:girl'], 1, 0, 70, 220, 118, 0.95);                                  // 뒤에서 떨고 있는 여자아이
      frame(heroImg, M.held ? Math.floor(t * 6) % 3 : 1, 2, hx + shake, 226, 150);          // 오른쪽을 보는 주인공
      const lunge = bark ? 18 * Math.sin(Math.min(1, (0.55 - M.bark) / 0.2) * Math.PI) : 0;
      frame(IMG['npc:dog'], bark ? 0 : 1, 1, 470 - lunge, 228, 120);                       // 왼쪽을 보는 강아지
      if (bark) { label('멍! 멍!', 470 - lunge, 82, 30, '#c0392b');
        c.strokeStyle = '#c0392b'; c.lineWidth = 3; for (let i = 0; i < 3; i++) { c.beginPath(); c.arc(420 - lunge, 150, 18 + i * 10, Math.PI * 0.8, Math.PI * 1.2); c.stroke(); } }
      if (scared) label('으… 무서워', hx, 52, 20, '#7a5a40');
      else if (M.held) label('버텨…!', hx, 52, 22);
      gauge(150, 236, 300, M.g, '#f08a5d', (x, y) => heart(x, y, 9));
      c.font = '600 13px "Gowun Dodum"'; c.fillStyle = '#7a5a40'; c.fillText('용기', 128, 245);
    } else if (M.type === 'greet') {
      const cx = W / 2, img = IMG['npc:' + (M.opt.sprite || 'lady')], hop = M.done === 'great' ? Math.abs(Math.sin(M.doneT * 12)) * 10 : 0;
      frame(img, 1, 0, cx, 238 - hop, 210);
      const fy = 78;                                                                      // 얼굴 근처 목표 원
      c.strokeStyle = '#6aa85a'; c.lineWidth = 5; c.setLineDash([]); c.beginPath(); c.arc(cx, fy, 34, 0, 7); c.stroke();
      if (M.done === null) {
        const r = RING_R(M.ring), near = Math.abs(r - 30) < 12;
        c.strokeStyle = near ? 'rgba(106,168,90,.95)' : 'rgba(192,112,42,.85)'; c.lineWidth = near ? 6 : 4;
        c.beginPath(); c.arc(cx, fy, Math.max(8, r + 4), 0, 7); c.stroke();
      }
      frame(heroImg, 1, 3, 120, 250, 120, 0.9);                                           // 앞에서 올려다보는 주인공(뒷모습)
      if (M.opt.who) { c.font = '600 14px "Gowun Dodum"'; c.fillStyle = '#7a5a40'; c.fillText(M.opt.who, cx, 250); }
    } else if (M.type === 'blow') {
      const cx = 330, card = IMG['card:potato'];
      if (card) {   // 원화 속 김 나는 감자를 크게
        const sx = card.width * 0.40, sy = card.height * 0.44, sw = card.width * 0.17, sh = card.height * 0.17;
        c.save(); c.beginPath(); c.ellipse(cx, 160, 120, 82, 0, 0, 7); c.clip();
        c.drawImage(card, sx, sy, sw, sh, cx - 130, 70, 260, 260 * sh / sw); c.restore();
        c.strokeStyle = 'rgba(107,70,48,.35)'; c.lineWidth = 3; c.beginPath(); c.ellipse(cx, 160, 120, 82, 0, 0, 7); c.stroke();
      }
      c.lineCap = 'round';
      for (let i = -1; i <= 1; i++) { const a = Math.max(0, M.heat * 1.2 - Math.abs(i) * 0.3); if (a <= 0) continue;
        c.strokeStyle = `rgba(255,255,255,${0.9 * a})`; c.lineWidth = 6; c.beginPath();
        for (let k = 0; k <= 12; k++) { const y = 92 - k * 6 * (0.5 + M.heat), x = cx + i * 34 + Math.sin(k * 0.8 + t * 5 + i * 2) * 8 * (1 - k / 14); k ? c.lineTo(x, y) : c.moveTo(x, y); }
        c.stroke(); }
      M.pops.forEach(p => { const u = p.t / 0.6; c.globalAlpha = 1 - u;                      // 호~ 바람 덩이가 감자 쪽으로
        c.fillStyle = 'rgba(255,255,255,.9)'; for (let k = 0; k < 3; k++) { c.beginPath(); c.arc(120 + u * 150 + k * 14, 120 - k * 6 + p.x * 40, 10 - k * 2, 0, 7); c.fill(); }
        label('호~', 110 + u * 120, 96 + p.x * 40, 24, '#5b85b8'); c.globalAlpha = 1; });
      frame(heroImg, 1, 2, 80, 250, 130);
      // 온도계
      const tx = 520, top = 50, bot = 200; c.fillStyle = '#fffaf0'; c.strokeStyle = 'rgba(107,70,48,.7)'; c.lineWidth = 2;
      c.beginPath(); c.roundRect(tx - 12, top, 24, bot - top, 12); c.fill(); c.stroke(); c.beginPath(); c.arc(tx, bot + 10, 18, 0, 7); c.fill(); c.stroke();
      const col = M.heat > 0.5 ? '#e0603a' : M.heat > 0.2 ? '#f0a050' : '#7fb0d8';
      c.fillStyle = col; c.beginPath(); c.arc(tx, bot + 10, 13, 0, 7); c.fill();
      const lvl = bot - (bot - top - 10) * Math.max(0, M.heat); c.beginPath(); c.roundRect(tx - 6, lvl, 12, bot - lvl + 8, 6); c.fill();
      c.font = '600 13px "Gowun Dodum"'; c.fillStyle = '#7a5a40'; c.fillText(M.heat > 0.5 ? '앗 뜨거' : M.heat > 0.2 ? '따끈' : '딱 좋아', tx, top - 14);
    } else if (M.type === 'lift') {
      const g = Math.min(1, M.g), slip = M.hit < 0 ? Math.sin(t * 50) * 6 * -M.hit / 0.3 : 0, wob = M.started && g < 1 ? Math.sin(t * 30) * 2 * (1 - g) : 0;
      frame(heroImg, M.lean < 0 ? 0 : M.lean > 0 ? 2 : 1, 0, W / 2 + slip, 238, 160);
      const logs = IMG['prop:logs'];
      if (logs) { const w = 170, h = w * logs.height / logs.width;
        c.save(); c.translate(W / 2 + wob + slip, 222 - 45 * g); c.rotate(M.lean * 0.05 * (g < 1 ? 1 : 0) + (M.hit < 0 ? 0.08 * Math.sin(t * 40) : 0));
        c.drawImage(logs, -w / 2, -h / 2, w, h); c.restore(); }
      // 번갈아 누를 키 (다음 차례를 크게)
      const touch = document.body.classList.contains('touch');
      [['L', 90, M.mp ? (M.pa || 1) + 'P' : touch ? '◀' : 'A'], ['R', W - 90, M.mp ? (M.pb || 2) + 'P' : touch ? '▶' : 'D']].forEach(([sd, x, txt]) => {
        const on = M.done === null && (M.next ? M.next === sd : true), pulse = on ? 1 + Math.sin(t * 10) * 0.06 : 1;
        c.save(); c.translate(x, 110); c.scale(pulse, pulse);
        c.fillStyle = on ? '#fffaf0' : 'rgba(255,250,240,.45)'; c.strokeStyle = on ? '#6b4630' : 'rgba(107,70,48,.35)'; c.lineWidth = 3;
        c.beginPath(); c.roundRect(-30, -30, 60, 60, 12); c.fill(); c.stroke();
        c.font = '700 30px "Gowun Dodum", sans-serif'; c.fillStyle = on ? '#3a2a20' : 'rgba(58,42,32,.35)'; c.fillText(txt, 0, 2); c.restore();
      });
      if (M.hit < 0) label('어이쿠!', W / 2 + 120, 70, 22, '#c0503a');
      else if (M.started && g < 1) label(M.lean < 0 ? '영차!' : '영차!', W / 2 + M.lean * 110, 80, 22);
      gauge(170, 236, 260, g, '#8fbf6a');
    }
    if (M.mp && M.done === null) {   // 친구와 하기: 1P·2P 표시
      const chip = (x, n, on, txt) => { c.save(); c.globalAlpha = on ? 1 : 0.4; c.fillStyle = P_COL[n]; c.beginPath(); c.roundRect(x - 34, 12, 68, 24, 12); c.fill();
        c.fillStyle = '#fffaf0'; c.font = '700 14px "Gowun Dodum", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(txt, x, 25); c.restore(); };
      const PA = M.pa || 1, PB = M.pb || 2;
      if (M.type === 'courage') { chip(W / 2 - 44, PA, !!M.h1, PA + (M.h1 ? 'P 꾹!' : 'P')); chip(W / 2 + 44, PB, !!M.h2, PB + (M.h2 ? 'P 꾹!' : 'P')); }
      if (M.type === 'greet') { const st = j => j === null ? '…' : '★'.repeat(j); chip(W / 2 - 44, PA, M.ja !== null, PA + 'P ' + st(M.ja)); chip(W / 2 + 44, PB, M.jb !== null, PB + 'P ' + st(M.jb)); }
    }
    if (M.done !== null) {
      const u = Math.min(1, M.doneT / 0.25);
      c.fillStyle = `rgba(255,250,238,${0.78 * u})`; c.fillRect(0, 0, W, H);
      c.save(); c.translate(W / 2, H / 2 - 10); c.scale(0.7 + 0.3 * u, 0.7 + 0.3 * u);
      label(M.word, 0, 0, 38, '#a84a14');
      const n = { great: 3, good: 2, soft: 1 }[M.done];
      if (n) for (let i = 0; i < 3; i++) { c.font = '28px sans-serif'; c.fillStyle = i < n ? '#f0b030' : 'rgba(107,70,48,.2)'; c.fillText('★', (i - 1) * 34, 44); }
      c.restore();
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => $('toast').hidden = true, 1600); }

  let menuOpen = false;
  function toggleMenu() { menuOpen = !menuOpen; $('menu').hidden = !menuOpen; }
  if (DEBUG) {
    $('btn-menu').hidden = false;
    Object.entries(MAPS).forEach(([id, m]) => {
      const b = document.createElement('button'); b.textContent = m.name;
      b.onclick = () => {
        toggleMenu();
        let at;
        if (m.type === 'side') at = [200, m.walkTop + 160];
        else { const g = m.gcell || TILE, r = m.grid.findIndex(row => row.includes('D')); at = [m.grid[r].indexOf('D') * g + 24, r * g - 30]; }
        transfer(id, at, m.type === 'side' ? 'right' : 'up');
      };
      $('menu-list').appendChild(b);
    });
    const sb = document.createElement('button'); sb.textContent = '이야기 단계 +1';
    sb.onclick = () => { S.st.step++; toast('단계 ' + S.st.step); };
    $('menu-list').appendChild(sb);
    $('menu-close').onclick = toggleMenu; $('btn-menu').onclick = toggleMenu;
  }


  // ================= 통행 편집기 (주소 끝에 #edit) =================
  const ED_KEY = 'whoami-walk-v1';
  const ED = { dirtyImg: true, mode: '.', brush: 1, down: false, dirty: false, tool: 'rect', start: null, cur: null };
  function editorSaved() { try { return JSON.parse(localStorage.getItem(ED_KEY)) || {}; } catch (e) { return {}; } }
  if (EDIT) {   // 저장된 편집 내용을 먼저 적용
    const sv = editorSaved();
    for (const [id, d] of Object.entries(sv)) if (MAPS[id]) {
      let w = walkDecode(d.walk); const tgt = MAPS[id].walk;
      if (w && tgt && w.length !== tgt.length) {   // 다른 칸 크기로 저장된 것 -> 지금 칸 크기로 맞춤
        const fy = w.length / tgt.length, fx = w[0].length / tgt[0].length;
        w = tgt.map((row, r) => row.split('').map((_, c) => (w[Math.floor((r + 0.5) * fy)] || '')[Math.floor((c + 0.5) * fx)] || '#').join(''));
      }
      if (w) MAPS[id].walk = w;
      let gd = d.grid; const gt = MAPS[id].grid;
      if (gd && gt && gd.length !== gt.length) {
        const fy = gd.length / gt.length, fx = gd[0].length / gt[0].length;
        gd = gt.map((row, r) => row.split('').map((_, c) => (gd[Math.floor((r + 0.5) * fy)] || '')[Math.floor((c + 0.5) * fx)] || '#').join(''));
      }
      if (gd) MAPS[id].grid = gd;
    }
  }
  const edCell = m => m.type === 'side' ? (m.cell || CELL_DEF) : (m.gcell || TILE);
  function edRows(m) {
    if (m.type === 'top') return m.grid;
    if (!m.walk) {   // 처음이면 지금 땅 띠로 시작
      const [w, h] = sizeOf(m), c = edCell(m);
      const cols = Math.ceil(w / c), rows = Math.ceil(h / c);
      m.walk = Array.from({ length: rows }, (_, r) => (r * c + c / 2 >= m.walkTop ? '.' : '#').repeat(cols));
    }
    return m.walk;
  }
  function editorLoad() {
    const m = S.map; edRows(m);
    $('ed-map').textContent = m.name + ` · 칸 ${edCell(m)}px (굵은 선 한 칸을 3×3으로 나눔)`;
    $('ed-door').hidden = m.type !== 'top';
    if (m.type !== 'top' && ED.mode === 'D') edMode('.');
  }
  function edMode(md) { ED.mode = md; document.querySelectorAll('#editor [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === md)); }
  function edPaint(ev) {
    const m = S.map, c = edCell(m), rows = edRows(m);
    const wx = S.cam.x + stX(ev) * DPR / S.scale, wy = S.cam.y + stY(ev) * DPR / S.scale;
    const cc = Math.floor(wx / c), rr = Math.floor(wy / c), half = [0, 0, 1, 2][ED.brush];
    const md = ev.buttons === 2 || ev.altKey ? '#' : ED.mode;
    for (let r = rr - half; r <= rr + half; r++) {
      if (!rows[r]) continue;
      const arr = rows[r].split('');
      for (let q = cc - half; q <= cc + half; q++) if (q >= 0 && q < arr.length) arr[q] = md;
      rows[r] = arr.join('');
    }
    ED.dirty = true; edSave();
  }
  function edCellAt(ev) {
    const c = edCell(S.map);
    return [Math.floor((S.cam.x + stX(ev) * DPR / S.scale) / c), Math.floor((S.cam.y + stY(ev) * DPR / S.scale) / c)];
  }
  function edFillRect(a, b, md) {
    const rows = edRows(S.map);
    const [c0, c1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])], [r0, r1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
    for (let r = Math.max(0, r0); r <= Math.min(rows.length - 1, r1); r++) {
      const arr = rows[r].split('');
      for (let q = Math.max(0, c0); q <= Math.min(arr.length - 1, c1); q++) arr[q] = md;
      rows[r] = arr.join('');
    }
    edSave();
  }
  function edSave() {
    const sv = editorSaved();
    sv[S.mapId] = S.map.type === 'side' ? { walk: walkEncode(S.map.walk) } : { grid: S.map.grid };
    ED.dirtyImg = true;
    try { localStorage.setItem(ED_KEY, JSON.stringify(sv)); } catch (e) {}
  }
  let edImg = null, edImgMap = null;
  function edBuildImg(m, rows) {
    const w = rows[0].length, h = rows.length;
    if (!edImg || edImg.width !== w || edImg.height !== h) { edImg = document.createElement('canvas'); edImg.width = w; edImg.height = h; }
    const g = edImg.getContext('2d'), id = g.createImageData(w, h), d = id.data;
    for (let r = 0; r < h; r++) for (let q = 0; q < w; q++) {
      const ch = rows[r][q], i = (r * w + q) * 4;
      if (ch === '.') { d[i] = 60; d[i + 1] = 220; d[i + 2] = 90; d[i + 3] = 80; }
      else if (ch === 'D') { d[i] = 60; d[i + 1] = 140; d[i + 2] = 255; d[i + 3] = 120; }
      else { d[i] = 230; d[i + 1] = 50; d[i + 2] = 50; d[i + 3] = 85; }
    }
    g.putImageData(id, 0, 0); edImgMap = m; ED.dirtyImg = false;
  }
  function drawEditor() {
    const m = S.map; if (!m) return;
    const c = edCell(m), rows = edRows(m), s = S.scale;
    {
      if (ED.dirtyImg || edImgMap !== m || !edImg) edBuildImg(m, rows);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(edImg, -S.cam.x * s, -S.cam.y * s, edImg.width * c * s, edImg.height * c * s);
    }
    try {
    const r0 = Math.max(0, Math.floor(S.cam.y / c)), r1 = Math.min(rows.length, Math.ceil((S.cam.y + CH / s) / c));
    if (false) for (let r = r0; r < r1; r++) for (let q = 0; q < rows[r].length; q++) {
      const ch = rows[r][q], x = (q * c - S.cam.x) * s, y = (r * c - S.cam.y) * s;
      if (x > CW || x + c * s < 0) continue;
      ctx.fillStyle = ch === '.' ? 'rgba(60,220,90,.28)' : ch === 'D' ? 'rgba(60,140,255,.45)' : 'rgba(230,50,50,.30)';
      ctx.fillRect(x, y, c * s, c * s);
      if (c * s > 10) { ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = 1; ctx.strokeRect(x, y, c * s, c * s); }
    }
    {   // 칸 선 (작은 칸 얇게, 3칸마다 굵게) — 실내·바깥 같게
      ctx.lineWidth = 1;
      for (let q = 0; q <= rows[0].length; q++) { const x = Math.round((q * c - S.cam.x) * s) + .5; if (x < 0 || x > CW) continue;
        ctx.strokeStyle = q % 3 ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.4)'; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, CH); ctx.stroke(); }
      for (let r = 0; r <= rows.length; r++) { const y = Math.round((r * c - S.cam.y) * s) + .5; if (y < 0 || y > CH) continue;
        ctx.strokeStyle = r % 3 ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.4)'; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(CW, y); ctx.stroke(); }
    }
    if (ED.start && ED.cur) {   // 사각형 선택 미리보기
      const [a, b] = [ED.start, ED.cur];
      const x = (Math.min(a[0], b[0]) * c - S.cam.x) * s, y = (Math.min(a[1], b[1]) * c - S.cam.y) * s;
      const w = (Math.abs(a[0] - b[0]) + 1) * c * s, h = (Math.abs(a[1] - b[1]) + 1) * c * s;
      ctx.fillStyle = ED.startMode === '#' ? 'rgba(230,50,50,.35)' : ED.startMode === 'D' ? 'rgba(60,140,255,.4)' : 'rgba(60,220,90,.35)';
      ctx.fillRect(x, y, w, h); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * DPR; ctx.setLineDash([8 * DPR, 6 * DPR]); ctx.strokeRect(x, y, w, h); ctx.setLineDash([]);
    }
    } catch (e) {}
  }
  if (EDIT) {
    $('editor').hidden = false;
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('pointerdown', e => {
      if (!S.map) return; ED.down = true;
      ED.startMode = e.button === 2 || e.altKey ? '#' : ED.mode;
      if (ED.tool === 'rect') { ED.start = ED.cur = edCellAt(e); } else edPaint(e);
    });
    canvas.addEventListener('pointermove', e => { if (!ED.down) return; if (ED.tool === 'rect') ED.cur = edCellAt(e); else edPaint(e); });
    addEventListener('pointerup', () => {
      if (ED.down && ED.tool === 'rect' && ED.start) edFillRect(ED.start, ED.cur, ED.startMode);
      ED.down = false; ED.start = ED.cur = null;
    });
    document.querySelectorAll('#editor [data-tool]').forEach(b => b.onclick = () => {
      ED.tool = b.dataset.tool; document.querySelectorAll('#editor [data-tool]').forEach(x => x.classList.toggle('on', x === b));
      $('ed-brushrow').hidden = ED.tool !== 'brush'; });
    $('ed-clear').onclick = () => { const rows = edRows(S.map); for (let r = 0; r < rows.length; r++) rows[r] = rows[r].replace(/[^#]/g, '#'); edSave(); toast('전부 막았어요. 갈 수 있는 곳을 사각형으로 선택해 보세요'); };
    document.querySelectorAll('#editor [data-mode]').forEach(b => b.onclick = () => edMode(b.dataset.mode));
    document.querySelectorAll('#editor [data-brush]').forEach(b => b.onclick = () => {
      ED.brush = +b.dataset.brush; document.querySelectorAll('#editor [data-brush]').forEach(x => x.classList.toggle('on', x === b)); });
    $('ed-reset').onclick = () => {
      const m = S.map;
      if (m.type === 'side') { m.walk = null; edRows(m); }
      const sv = editorSaved(); delete sv[S.mapId]; try { localStorage.setItem(ED_KEY, JSON.stringify(sv)); } catch (e) {}
      if (m.type === 'top') toast('실내 맵은 새로고침하면 원래대로 돌아가요');
    };
    $('ed-copy').onclick = async () => {
      const txt = JSON.stringify(editorSaved());
      $('ed-out').value = txt; $('ed-out').hidden = false; $('ed-out').select();
      try { await navigator.clipboard.writeText(txt); toast('복사했어요. Claude에게 붙여넣어 주세요'); }
      catch (e) { toast('아래 글상자 내용을 전체 선택해서 복사해 주세요'); }
    };
    edMode('.');
  }


  // ================= 칠해서 움직이기 (#fx 편집기 + 실제 게임) =================
  // 배경 위에 칠한 곳(반 해상도 칸)을 조각으로 떼어 내고, 뒤 빈자리는 주변 색으로 메운 뒤 조각을 흔든다
  const KINDS = [
    { id: 1, name: '🌱 풀', color: [76, 175, 80], pivot: 'bottom', amp: 10, ratio: 0.2, f: 1.9 },
    { id: 2, name: '🍃 매달린 잎', color: [205, 210, 40], pivot: 'top', amp: 11, ratio: 0.22, f: 2.1 },
    { id: 3, name: '🌳 나뭇잎 덩이', color: [30, 110, 40], pivot: 'bottom', amp: 9, ratio: 0.08, f: 0.9 },
    { id: 4, name: '🪟 커튼', color: [255, 138, 101], pivot: 'top', amp: 7, ratio: 0.08, f: 1.0 },
    { id: 5, name: '🚩 깃발·천', color: [229, 57, 53], pivot: 'top', amp: 10, ratio: 0.22, f: 1.8 },
    { id: 6, name: '☁️ 구름', color: [66, 165, 245], pivot: 'none', amp: 45, ratio: 1, f: 0.07 },
  ];
  const KIND = Object.fromEntries(KINDS.map(k => [k.id, k]));
  // 종류별 세기 배율 (편집기에서 조절 → 복사에 같이 담겨 옴)
  const AMPMUL = Object.assign({}, typeof FXAMP !== 'undefined' ? FXAMP : {});
  if (FXED) try { Object.assign(AMPMUL, JSON.parse(localStorage.getItem('whoami-fxamp')) || {}); } catch (e) {}
  const mulOf = id => AMPMUL[id] ?? 1;
  const PAINT_KEY = 'whoami-fxpaint-v1';
  const PAINT = {};       // mapId -> { w, h, lab: Uint8Array }  (반 해상도)
  const PB = {};          // mapId -> { bg: canvas, pieces }  만들어 둔 결과
  const ORIG = {};        // bg 이름 -> ImageData
  const bgNow = () => (PB[S.mapId] && PB[S.mapId].bg) || bgOf(S.map);
  function paintSaved() { try { return JSON.parse(localStorage.getItem(PAINT_KEY)) || {}; } catch (e) { return {}; } }
  function rleEnc(lab) { const out = []; let v = lab[0], n = 0; for (let i = 0; i < lab.length; i++) { if (lab[i] === v) n++; else { out.push(v + ':' + n); v = lab[i]; n = 1; } } out.push(v + ':' + n); return out.join(','); }
  function rleDec(str, len) { const lab = new Uint8Array(len); let i = 0; for (const p of str.split(',')) { const [v, n] = p.split(':').map(Number); lab.fill(v, i, i + n); i += n; } return lab; }
  function paintOf(mapId) {
    if (PAINT[mapId]) return PAINT[mapId];
    const m = MAPS[mapId], im = IMG['bg:' + m.bg]; if (!im) return null;
    const w = Math.ceil(im.width / 2), h = Math.ceil(im.height / 2);
    const src = (FXED && paintSaved()[mapId]) || (typeof FXPAINT !== 'undefined' && FXPAINT[mapId]);
    let lab = null; try { lab = src ? rleDec(src, w * h) : null; } catch (e) {}
    return (PAINT[mapId] = { w, h, lab: lab || new Uint8Array(w * h) });
  }
  function origOf(bg) {
    if (ORIG[bg]) return ORIG[bg];
    const im = IMG['bg:' + bg], c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0);
    return (ORIG[bg] = g.getImageData(0, 0, im.width, im.height));
  }
  function ensurePaint(mapId) { if (!(mapId in PB)) buildPaint(mapId); }
  // 빈자리 메우기: 아는 픽셀을 점점 크게 평균 내서(push) 다시 내려오며(pull) 구멍을 채움
  function pushPull(px, known, w, h) {
    const lv = [{ w, h, c: px, k: known }];
    while (lv[lv.length - 1].w > 1 || lv[lv.length - 1].h > 1) {
      const a = lv[lv.length - 1], nw = Math.ceil(a.w / 2), nh = Math.ceil(a.h / 2);
      const c = new Float32Array(nw * nh * 3), k = new Float32Array(nw * nh);
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
        const i = y * a.w + x, j = (y >> 1) * nw + (x >> 1);
        k[j] += a.k[i] / 4; c[j * 3] += a.c[i * 3] / 4; c[j * 3 + 1] += a.c[i * 3 + 1] / 4; c[j * 3 + 2] += a.c[i * 3 + 2] / 4;
      }
      lv.push({ w: nw, h: nh, c, k });
    }
    const top = lv[lv.length - 1]; let full = new Float32Array(3);
    for (let ch = 0; ch < 3; ch++) full[ch] = top.k[0] > 0 ? top.c[ch] / top.k[0] : 200;
    for (let L = lv.length - 2; L >= 0; L--) {
      const a = lv[L], pw = lv[L + 1].w, nf = new Float32Array(a.w * a.h * 3);
      for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
        const i = y * a.w + x, j = (y >> 1) * pw + (x >> 1), kk = Math.min(1, a.k[i]);
        for (let ch = 0; ch < 3; ch++) nf[i * 3 + ch] = (kk > 0 ? a.c[i * 3 + ch] / Math.max(a.k[i], 1e-6) * kk : 0) + (1 - kk) * full[j * 3 + ch];
      }
      full = nf;
    }
    return full;
  }
  function buildPaint(mapId) {
    const m = MAPS[mapId]; PB[mapId] = null;
    const baked = typeof FXBAKE !== 'undefined' && FXBAKE[mapId], bb = IMG[`fxb:${mapId}:bg`], bp = IMG[`fxb:${mapId}:pc`];
    if (baked && bb && bp && !(FXED && ((PAINT[mapId] && PAINT[mapId].edited) || (mapId in paintSaved() && paintSaved()[mapId] !== FXPAINT[mapId])))) {   // 굳혀 둔 결과
      PB[mapId] = { bg: bb, pieces: baked.map(([x, y, w, h, kind]) => ({ kind, x, y, w, h, img: bp, sx: x, sy: y })) };
      return;
    }
    const P = paintOf(mapId); if (!P || !P.lab.some(v => v)) return;
    const im = IMG['bg:' + m.bg], O = origOf(m.bg), W = im.width, H = im.height, { w, h, lab } = P;
    // 같은 종류끼리 이어진 덩어리 찾기
    const seen = new Uint8Array(w * h), comps = [], stack = [];
    for (let i0 = 0; i0 < lab.length; i0++) {
      if (!lab[i0] || seen[i0]) continue;
      const kind = lab[i0], px = []; let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      stack.push(i0); seen[i0] = 1;
      while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i / w) | 0; px.push(i);
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const j of [i - 1, i + 1, i - w, i + w]) {
          if (j < 0 || j >= lab.length || seen[j] || lab[j] !== kind) continue;
          if ((j === i - 1 && x === 0) || (j === i + 1 && x === w - 1)) continue;
          seen[j] = 1; stack.push(j);
        }
      }
      if (px.length >= 6) comps.push({ kind, px, x0, y0, x1, y1 });
    }
    // 바탕: 원래 그림 복사 후 조각 자리 메우기
    const bgc = document.createElement('canvas'); bgc.width = W; bgc.height = H;
    const bg = bgc.getContext('2d'); bg.putImageData(O, 0, 0);
    const pieces = [];
    for (const c of comps) {
      const M = 10, X0 = Math.max(0, c.x0 * 2 - M), Y0 = Math.max(0, c.y0 * 2 - M), X1 = Math.min(W, c.x1 * 2 + 2 + M), Y1 = Math.min(H, c.y1 * 2 + 2 + M);
      const rw = X1 - X0, rh = Y1 - Y0, hole = new Uint8Array(rw * rh);
      for (const i of c.px) { const hx = (i % w) * 2 - X0, hy = ((i / w) | 0) * 2 - Y0;
        for (let dy = -2; dy < 4; dy++) for (let dx = -2; dx < 4; dx++) { const xx = hx + dx, yy = hy + dy; if (xx >= 0 && yy >= 0 && xx < rw && yy < rh) hole[yy * rw + xx] = 1; } }
      const region = bg.getImageData(X0, Y0, rw, rh), d = region.data;
      const col = new Float32Array(rw * rh * 3), kn = new Float32Array(rw * rh);
      for (let i = 0; i < rw * rh; i++) { kn[i] = hole[i] ? 0 : 1; if (!hole[i]) { col[i * 3] = d[i * 4]; col[i * 3 + 1] = d[i * 4 + 1]; col[i * 3 + 2] = d[i * 4 + 2]; } }
      const f = pushPull(col, kn, rw, rh);
      for (let pass = 0; pass < 2; pass++) for (let y = 1; y < rh - 1; y++) for (let x = 1; x < rw - 1; x++) {   // 메운 곳만 살짝 뭉개기
        const i = y * rw + x; if (!hole[i]) continue;
        for (let ch = 0; ch < 3; ch++) f[i * 3 + ch] = (f[i * 3 + ch] * 2 + f[(i - 1) * 3 + ch] + f[(i + 1) * 3 + ch] + f[(i - rw) * 3 + ch] + f[(i + rw) * 3 + ch]) / 6;
      }
      for (let i = 0; i < rw * rh; i++) if (hole[i]) { const n = (Math.random() - 0.5) * 7;
        d[i * 4] = f[i * 3] + n; d[i * 4 + 1] = f[i * 3 + 1] + n; d[i * 4 + 2] = f[i * 3 + 2] + n; d[i * 4 + 3] = 255; }
      bg.putImageData(region, X0, Y0);
      // 조각 그림: 원래 그림에서 칠한 모양대로 (가장자리 부드럽게)
      const sx = c.x0 * 2, sy = c.y0 * 2, sw = (c.x1 - c.x0 + 1) * 2, sh = (c.y1 - c.y0 + 1) * 2;
      const mk = document.createElement('canvas'); mk.width = c.x1 - c.x0 + 1; mk.height = c.y1 - c.y0 + 1;
      const mg = mk.getContext('2d'), md = mg.createImageData(mk.width, mk.height);
      for (const i of c.px) { const j = (((i / w) | 0) - c.y0) * mk.width + (i % w - c.x0); md.data[j * 4 + 3] = 255; }
      mg.putImageData(md, 0, 0);
      const sp = document.createElement('canvas'); sp.width = sw; sp.height = sh;
      const sg = sp.getContext('2d'); sg.imageSmoothingEnabled = true; sg.drawImage(mk, 0, 0, sw, sh);
      sg.globalCompositeOperation = 'source-in'; sg.drawImage(im, sx, sy, sw, sh, 0, 0, sw, sh);
      pieces.push({ kind: c.kind, x: sx, y: sy, w: sw, h: sh, img: sp });
    }
    PB[mapId] = { bg: bgc, pieces };
  }
  function drawPaint(cx, cy, s, move) {
    const B = PB[S.mapId]; if (!B) return;
    const t = S.t;
    ctx.save(); ctx.imageSmoothingEnabled = true;
    for (const p of B.pieces) {
      const K = KIND[p.kind];
      if (p.x > cx + CW / s + 40 || p.x + p.w < cx - 40 || p.y > cy + CH / s + 40 || p.y + p.h < cy - 40) continue;
      if (K.pivot === 'none') {   // 구름: 천천히 옆으로 오갔다
        const dx = move ? K.amp * mulOf(p.kind) * Math.sin(t * K.f + p.x * 0.01) : 0, dy = move ? 1.2 * Math.sin(t * 0.13 + p.x) : 0;
        ctx.drawImage(p.img, p.sx || 0, p.sy || 0, p.w, p.h, (p.x + dx - cx) * s, (p.y + dy - cy) * s, p.w * s, p.h * s);
        continue;
      }
      const amp = Math.min(K.amp, Math.max(1, p.h * K.ratio)) * mulOf(p.kind);
      const SL = p.w > 140 ? 64 : p.w;           // 넓은 조각은 세로로 나눠 물결처럼
      for (let x = 0; x < p.w; x += SL) {
        const ww = Math.min(SL, p.w - x), mx = p.x + x + ww / 2;
        const gust = 0.6 + 0.4 * Math.sin(t * 0.5 - mx * 0.003);
        const ph = t * K.f - mx * 0.005;
        const off = move ? amp * gust * (0.72 * Math.sin(ph) + 0.28 * Math.sin(ph * 2.3 + 1.7)) : 0;
        const top = K.pivot === 'top', pyw = top ? p.y : p.y + p.h;
        ctx.save();
        ctx.translate((mx - cx) * s, (pyw - cy) * s);
        ctx.transform(1, 0, top ? off / p.h : -off / p.h, 1, 0, 0);
        if (p.kind === 3 && move) ctx.translate(0.5 * off * s, 0);
        ctx.drawImage(p.img, (p.sx || 0) + x, p.sy || 0, ww + (x + ww < p.w ? 0.6 : 0), p.h, (p.x + x - mx) * s, (p.y - pyw) * s, (ww + (x + ww < p.w ? 0.6 : 0)) * s, p.h * s);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // ---------- 편집기 ----------
  const FE = { kind: 1, tool: 'brush', size: 16, tol: 70, view: true, down: false, undo: [], ov: null, ovMap: null };
  function fxEdLoad() {
    const P = paintOf(S.mapId);
    $('fx-map').textContent = S.map.name + ' · 칠한 곳 ' + (P ? Math.round(P.lab.reduce((a, v) => a + (v ? 1 : 0), 0) * 4 / 1000) + 'k 픽셀' : '');
    FE.ovMap = null; FE.undo = [];
  }
  function fxOverlay() {
    const P = paintOf(S.mapId);
    if (FE.ovMap !== S.mapId || !FE.ov) {
      FE.ov = document.createElement('canvas'); FE.ov.width = P.w; FE.ov.height = P.h; FE.ovMap = S.mapId;
      const g = FE.ov.getContext('2d'), id = g.createImageData(P.w, P.h);
      for (let i = 0; i < P.lab.length; i++) if (P.lab[i]) { const c = KIND[P.lab[i]].color; id.data.set([c[0], c[1], c[2], 120], i * 4); }
      g.putImageData(id, 0, 0);
    }
    return FE.ov;
  }
  function drawFxOverlay(cx, cy, s) {
    if (!FE.view || !S.map) return;
    const ov = fxOverlay();
    ctx.save(); ctx.imageSmoothingEnabled = false;
    ctx.drawImage(ov, -cx * s, -cy * s, ov.width * 2 * s, ov.height * 2 * s);
    if (FE.hover) {   // 붓 크기 표시
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * DPR; ctx.setLineDash([5 * DPR, 4 * DPR]);
      ctx.beginPath(); ctx.arc((FE.hover[0] - cx) * s, (FE.hover[1] - cy) * s, FE.size * s, 0, 7); ctx.stroke();
    }
    ctx.restore();
  }
  function fxDab(wx, wy, erase) {
    const P = paintOf(S.mapId), O = origOf(S.map.bg), W = O.width;
    const r = FE.size / 2, hx = wx / 2, hy = wy / 2;
    const val = erase || FE.tool === 'erase' ? 0 : FE.kind;
    const ci = (Math.round(wy) * W + Math.round(wx)) * 4, ref = [O.data[ci], O.data[ci + 1], O.data[ci + 2]];
    const x0 = Math.max(0, Math.floor(hx - r)), x1 = Math.min(P.w - 1, Math.ceil(hx + r)), y0 = Math.max(0, Math.floor(hy - r)), y1 = Math.min(P.h - 1, Math.ceil(hy + r));
    if (x1 < x0 || y1 < y0) return;
    const g = fxOverlay().getContext('2d'), id = g.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if ((x - hx) ** 2 + (y - hy) ** 2 > r * r) continue;
      if (FE.tool === 'magnet' && val) {
        const oi = (Math.min(O.height - 1, y * 2) * W + Math.min(W - 1, x * 2)) * 4;
        if (Math.abs(O.data[oi] - ref[0]) + Math.abs(O.data[oi + 1] - ref[1]) + Math.abs(O.data[oi + 2] - ref[2]) > FE.tol) continue;
      }
      P.lab[y * P.w + x] = val;
      const j = ((y - y0) * (x1 - x0 + 1) + (x - x0)) * 4, c = val ? KIND[val].color : [0, 0, 0];
      id.data[j] = c[0]; id.data[j + 1] = c[1]; id.data[j + 2] = c[2]; id.data[j + 3] = val ? 120 : 0;
    }
    g.putImageData(id, x0, y0);
  }
  function fxSave() {
    const sv = paintSaved(), P = paintOf(S.mapId);
    if (P.lab.some(v => v)) sv[S.mapId] = rleEnc(P.lab); else delete sv[S.mapId];
    try { localStorage.setItem(PAINT_KEY, JSON.stringify(sv)); } catch (e) { toast('저장 공간이 모자라요. 📋 복사해서 보내 주세요'); }
  }
  if (FXED) {
    $('fxed').hidden = false;
    KINDS.forEach(k => { const b = document.createElement('button'); b.textContent = k.name; b.dataset.kind = k.id;
      b.style.boxShadow = `inset 4px 0 0 rgb(${k.color})`; b.onclick = () => { FE.kind = k.id; if (FE.tool === 'erase') setTool('brush'); markKind(); }; $('fx-kinds').append(b); });
    const markKind = () => document.querySelectorAll('#fx-kinds button').forEach(b => b.classList.toggle('on', +b.dataset.kind === FE.kind));
    const setTool = t => { FE.tool = t; document.querySelectorAll('[data-ftool]').forEach(b => b.classList.toggle('on', b.dataset.ftool === t)); $('fx-tolrow').hidden = t !== 'magnet'; };
    markKind();
    const showMul = () => { const v = mulOf(FE.kind); $('fx-mul').value = v * 100; $('fx-mul-n').textContent = '×' + v.toFixed(1); };
    $('fx-kinds').addEventListener('click', showMul); showMul();
    $('fx-mul').oninput = e => { AMPMUL[FE.kind] = e.target.value / 100; showMul();
      try { localStorage.setItem('whoami-fxamp', JSON.stringify(AMPMUL)); } catch (er) {} };
    document.querySelectorAll('[data-ftool]').forEach(b => b.onclick = () => setTool(b.dataset.ftool));
    $('fx-size').oninput = e => { FE.size = +e.target.value; $('fx-size-n').textContent = FE.size; };
    $('fx-tol').oninput = e => { FE.tol = +e.target.value; $('fx-tol-n').textContent = FE.tol; };
    const toggleView = () => { FE.view = !FE.view; $('fx-view').classList.toggle('on', FE.view); };
    $('fx-view').onclick = toggleView;
    const undo = () => { const u = FE.undo.pop(); if (!u) return toast('더 되돌릴 게 없어요');
      paintOf(S.mapId).lab.set(u); paintOf(S.mapId).edited = true; FE.ovMap = null; fxSave(); buildPaint(S.mapId); };
    $('fx-undo').onclick = undo;
    $('fx-clear').onclick = () => { const P = paintOf(S.mapId); FE.undo.push(P.lab.slice()); P.lab.fill(0); P.edited = true; FE.ovMap = null; fxSave(); buildPaint(S.mapId); toast('이 맵에 칠한 걸 지웠어요 (되돌리기 가능)'); };
    $('fx-copy').onclick = async () => {
      const txt = JSON.stringify(Object.assign({ _amp: AMPMUL }, paintSaved()));
      $('fx-out').value = txt; $('fx-out').hidden = false; $('fx-out').select();
      try { await navigator.clipboard.writeText(txt); toast('복사했어요. Claude에게 붙여넣어 주세요'); }
      catch (e) { toast('아래 글상자 내용을 전체 선택해서 복사해 주세요'); }
    };
    addEventListener('keydown', e => {
      if (e.code === 'KeyV' && !e.repeat) toggleView();
      if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopImmediatePropagation(); undo(); }
    }, true);
    const toW = e => [S.cam.x + stX(e) * DPR / S.scale, S.cam.y + stY(e) * DPR / S.scale];
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('pointerdown', e => {
      if (!S.map) return; FE.down = true; FE.erase = e.button === 2 || e.altKey;
      FE.undo.push(paintOf(S.mapId).lab.slice()); if (FE.undo.length > 25) FE.undo.shift();
      FE.last = toW(e); fxDab(...FE.last, FE.erase);
    });
    canvas.addEventListener('pointermove', e => {
      FE.hover = toW(e);
      if (!FE.down) return;
      const [x, y] = toW(e), [lx, ly] = FE.last, n = Math.ceil(Math.hypot(x - lx, y - ly) / Math.max(2, FE.size / 4));
      for (let i = 1; i <= n; i++) fxDab(lx + (x - lx) * i / n, ly + (y - ly) * i / n, FE.erase);
      FE.last = [x, y];
    });
    canvas.addEventListener('pointerleave', () => FE.hover = null);
    addEventListener('pointerup', () => { if (!FE.down) return; FE.down = false; paintOf(S.mapId).edited = true; fxSave(); buildPaint(S.mapId); fxEdLoad(); });
  }

  // ================= 배경 음악 =================
  const MUSIC = { cur: null, name: null, vol: 0.55, muted: false, fades: [] };
  const VOL = { bgm: 0.8, sfx: 0.8 };                // 설정 창의 드래그 바 (0~1)
  try { const v = JSON.parse(localStorage.getItem('whoami-vol')); if (v) Object.assign(VOL, v); } catch (e) {}
  const bgmLevel = () => MUSIC.vol / 0.8 * VOL.bgm * (S.paused ? 0.4 : 1);   // 0.8일 때 원래 크기 · 멈춤 중엔 작게
  const tracks = {};
  function track(name) {
    if (!tracks[name]) { const a = new Audio(`assets/bgm/${name}.mp3`); a.loop = true; a.preload = 'auto'; a.volume = 0; tracks[name] = a; }
    return tracks[name];
  }
  function fadeTo(a, target, sec, then) {
    MUSIC.fades = MUSIC.fades.filter(f => f.a !== a);
    MUSIC.fades.push({ a, from: a.volume, to: target, t: 0, sec, then });
  }
  function playBgm(name) {
    if (!name || name === MUSIC.name) return;
    const old = MUSIC.cur;
    if (old) fadeTo(old, 0, 1.2, () => old.pause());
    MUSIC.name = name; MUSIC.cur = track(name);
    const a = MUSIC.cur;
    if (a.paused) { a.volume = 0; a.play().catch(() => {}); }
    fadeTo(a, bgmLevel(), 1.6);
  }
  function stepMusic(dt) {
    for (const f of MUSIC.fades) {
      f.t += dt; const p = Math.min(1, f.t / f.sec);
      f.a.volume = Math.max(0, Math.min(1, f.from + (f.to - f.from) * p));
      if (p >= 1) { f.done = true; f.then && f.then(); }
    }
    MUSIC.fades = MUSIC.fades.filter(f => !f.done);
  }
  function applyVolume() {
    try { localStorage.setItem('whoami-vol', JSON.stringify(VOL)); } catch (e) {}
    $('btn-sound').textContent = VOL.bgm + VOL.sfx === 0 ? '🔇' : '🔊';
    if (MUSIC.cur) { if (VOL.bgm > 0 && MUSIC.cur.paused && !document.hidden) MUSIC.cur.play().catch(() => {}); fadeTo(MUSIC.cur, Math.min(1, bgmLevel()), 0.15); }
    document.querySelectorAll('[data-voln]').forEach(el => el.textContent = Math.round(VOL[el.dataset.voln] * 100));
    document.querySelectorAll('[data-vol]').forEach(el => { if (document.activeElement !== el) el.value = VOL[el.dataset.vol] * 100; });
  }
  const SPEEDS = { slow: 18, normal: 34, fast: 70, instant: 9999 };
  let TSPEED = 34;
  try { TSPEED = SPEEDS[localStorage.getItem('whoami-speed')] || 34; } catch (e) {}
  let FXON = true;
  try { FXON = localStorage.getItem('whoami-fx') !== '0'; } catch (e) {}
  function bindVol(root) {
    root.querySelectorAll('[data-speed]').forEach(b => {
      b.classList.toggle('on', SPEEDS[b.dataset.speed] === TSPEED);
      b.onclick = e => { e.stopPropagation(); TSPEED = SPEEDS[b.dataset.speed]; try { localStorage.setItem('whoami-speed', b.dataset.speed); } catch (er) {}
        document.querySelectorAll('[data-speed]').forEach(o => o.classList.toggle('on', o.dataset.speed === b.dataset.speed)); playSfx('click', 0.3); };
    });
    root.querySelectorAll('[data-full]').forEach(el => { el.checked = FS_WANT; el.onchange = () => { setFullWant(el.checked); if (el.checked) enterFull(false); }; });
    root.querySelectorAll('[data-mini]').forEach(el => {
      el.checked = MINION;
      el.onchange = () => { MINION = el.checked; try { localStorage.setItem('whoami-mini', MINION ? '1' : '0'); } catch (e) {}
        document.querySelectorAll('[data-mini]').forEach(o => o.checked = MINION); };
    });
    root.querySelectorAll('[data-fx]').forEach(el => {
      el.checked = FXON;
      el.onchange = () => { FXON = el.checked; try { localStorage.setItem('whoami-fx', FXON ? '1' : '0'); } catch (e) {}
        document.querySelectorAll('[data-fx]').forEach(o => o.checked = FXON); };
    });
    root.querySelectorAll('[data-vol]').forEach(el => {
      el.oninput = () => { VOL[el.dataset.vol] = el.value / 100; applyVolume(); };
      if (el.dataset.vol === 'sfx') el.onchange = () => playSfx('click', 0.5);   // 효과음 크기 미리 듣기
    });
  }
  bindVol(document);
  $('btn-sound').onclick = e => { e.stopPropagation(); $('vol-panel').hidden = !$('vol-panel').hidden; };
  document.addEventListener('pointerdown', e => { if (!$('vol-panel').hidden && !$('vol-panel').contains(e.target) && e.target !== $('btn-sound')) $('vol-panel').hidden = true; });
  ['pointerdown', 'keydown'].forEach(t => $('vol-panel').addEventListener(t, e => e.stopPropagation()));
  $('btn-sound').addEventListener('pointerdown', e => e.stopPropagation());
  if (DEBUG) window.__bgm = () => ({ name: MUSIC.name, vol: MUSIC.cur && +MUSIC.cur.volume.toFixed(2), playing: MUSIC.cur && !MUSIC.cur.paused, others: Object.entries(tracks).filter(([n, a]) => !a.paused && n !== MUSIC.name).map(([n]) => n) });
  applyVolume();
  document.addEventListener('visibilitychange', () => {   // 다른 탭으로 가면 멈춤
    if (!MUSIC.cur) return;
    if (document.hidden) MUSIC.cur.pause(); else MUSIC.cur.play().catch(() => {});
  });


  // ================= 효과음 =================
  const AC = window.AudioContext ? new AudioContext() : null;
  const SBUF = {};
  async function loadSfx(name) {
    if (!AC || SBUF[name]) return;
    try { const r = await fetch(`assets/sfx/${name}.mp3`); SBUF[name] = await AC.decodeAudioData(await r.arrayBuffer()); } catch (e) {}
  }
  Object.values(SFX).flat().forEach(loadSfx);
  const sfxTurn = {};
  function playSfx(group, vol = 0.7, vary = 0) {
    if (!AC || VOL.sfx <= 0) return;
    const list = SFX[group] || [group];
    sfxTurn[group] = ((sfxTurn[group] || 0) + 1) % list.length;   // 번갈아
    const buf = SBUF[list[sfxTurn[group]]]; if (!buf) return;
    if (AC.state === 'suspended') AC.resume();
    const src = AC.createBufferSource(), g = AC.createGain();
    src.buffer = buf; src.playbackRate.value = 1 + (Math.random() * 2 - 1) * vary;
    g.gain.value = vol * (1 - Math.random() * vary * 2) * VOL.sfx / 0.8;
    src.connect(g).connect(AC.destination); src.start();
    if (DEBUG) (window.__sfxLog = window.__sfxLog || []).push(list[sfxTurn[group]]);
  }

  // 주변 소리 (개울물, 모닥불 등) — 가까울수록 크게
  const AMB = { src: null, gain: null, name: null };
  function ambientUpdate() {
    if (!AC) return;
    const a = S.map && S.map.ambient;
    const want = a && SBUF[a.sfx] ? a.sfx : null;
    if (want !== AMB.name) {
      if (AMB.src) { const g = AMB.gain, sr = AMB.src; g.gain.setTargetAtTime(0, AC.currentTime, 0.3); setTimeout(() => { try { sr.stop(); } catch (e) {} }, 1500); }
      AMB.src = AMB.gain = null; AMB.name = want;
      if (want) {
        const src = AC.createBufferSource(), g = AC.createGain();
        src.buffer = SBUF[want]; src.loop = true; g.gain.value = 0;
        src.connect(g).connect(AC.destination); src.start(); AMB.src = src; AMB.gain = g;
      }
    }
    if (AMB.gain) {
      const d = Math.hypot(S.hero.x - a.x, (S.hero.y - a.y) * 0.6);
      const t = Math.max(0, Math.min(1, (a.far - d) / (a.far - a.near)));
      const v = S.fading || document.hidden ? 0 : a.vol * (t > 0 ? (a.floor ?? 0.15) + (1 - (a.floor ?? 0.15)) * t : (a.floor ?? 0.15)) * VOL.sfx / 0.8;
      AMB.gain.gain.setTargetAtTime(v, AC.currentTime, 0.25);
    }
  }
  let lastStepFrame = -1;
  function stepSounds() {
    const h = S.hero;
    if (!h.moving) { lastStepFrame = -1; return; }
    const fr = Math.floor(h.anim) % 4;               // 걷기 순서 [서기, 걷기1, 서기, 걷기2] 중 발 딛는 칸
    if (fr !== lastStepFrame && (fr === 1 || fr === 3)) {
      const kind = S.map.steps || (S.map.type === 'side' ? 'dirt' : 'wood');
      playSfx(SFX['step_' + kind] ? 'step_' + kind : 'step_dirt', 0.28, 0.06);   // 발소리 크기 (바깥 / 실내)
    }
    lastStepFrame = fr;
  }


  // ================= 느낌표 위치 편집기 (주소 끝에 #mark) =================
  if (MARKED) {
    const bar = document.createElement('div'); bar.id = 'mk-bar';
    bar.innerHTML = '<b>느낌표 위치 편집</b> 끌어서 옮기기 · 오른쪽 클릭: 원래대로 · M: 맵 이동 '
      + '<button id="mk-copy">결과 복사</button><button id="mk-reset">모두 원래대로</button>';
    bar.style.cssText = 'position:fixed;left:50%;bottom:8px;transform:translateX(-50%);z-index:20;background:#fbf3e2;border:2px solid #6b4630;border-radius:10px;padding:6px 12px;font:14px sans-serif;color:#3a2a20;display:flex;gap:8px;align-items:center;white-space:nowrap';
    document.body.appendChild(bar);
    const saveMK = () => { try { localStorage.setItem(MK_KEY, JSON.stringify(MK.user)); } catch (e) {} };
    const at = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height]; };
    // 화면 위 다른 층(효과·터치 패드)에 가려도 잡히도록 창 전체에서 받음
    const R = () => 30 * DPR;
    const hit = (x, y) => MK.hits.slice().reverse().map(h => ({ h, d: Math.hypot(x - h.X, y - (h.Y - 18 * h.k)) })).filter(o => o.d < Math.max(R(), 26 * o.h.k)).sort((a, b) => a.d - b.d).map(o => o.h)[0];
    const onUi = e => e.target && e.target.closest && e.target.closest('#mk-bar, #menu, #pause, button, input');
    addEventListener('contextmenu', e => { if (onUi(e)) return; const h = hit(...at(e)); if (h) { e.preventDefault(); delete MK.user[h.key]; saveMK(); toast('원래 위치로'); } }, true);
    addEventListener('pointerdown', e => {
      if (e.button !== 0 || onUi(e)) return; const [x, y] = at(e), h = hit(x, y); if (!h) return;
      MK.drag = { key: h.key, gx: x - h.X, gy: y - h.Y }; e.preventDefault(); e.stopPropagation();
    }, true);
    addEventListener('pointermove', e => {
      if (!MK.drag) return; e.preventDefault(); const [x, y] = at(e), h = MK.hits.find(q => q.key === MK.drag.key); if (!h) return;
      const s = S.scale; MK.user[h.key] = [Math.round((x - MK.drag.gx - h.sx) / s), Math.round((y - MK.drag.gy - h.sy) / s)];
    }, true);
    addEventListener('pointerup', () => { if (MK.drag) { MK.drag = null; saveMK(); toast('옮겼어요'); } }, true);
    document.body.classList.add('mk-mode');
    $('mk-copy').onclick = () => {
      const txt = JSON.stringify(MK.user);
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(() => toast('복사했어요! 채팅창에 붙여 넣어 주세요'))
        .catch(() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'application/json' })); a.download = 'markpos.json'; a.click(); toast('markpos.json 파일로 저장했어요'); });
    };
    $('mk-reset').onclick = () => { if (Object.keys(MK.user).length) { MK.user = {}; saveMK(); toast('모두 원래대로'); } };
  }

  // ---------------- save ----------------
  const SAVE_KEY = 'whoami-save-v1';
  function save() {
    if (MP.on) return;   // 친구와 하기는 저장하지 않음 (혼자 하던 이야기를 덮지 않게)
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ st: S.st, look: S.look, map: S.mapId, x: S.hero.x, y: S.hero.y, goal: S.goalText })); } catch (e) {}
  }
  function loadSave() { try { return JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (e) { return null; } }

  // ---------------- boot ----------------
  let last = 0;
  let loopErr = 0;
  function loop(t) {
    requestAnimationFrame(loop);   // 한 장면에서 오류가 나도 게임 전체가 멈추지 않게 먼저 다음 장을 예약
    const dt = Math.min(0.05, (t - last) / 1000 || 0); last = t;
    try { if (S.started) update(dt); } catch (e) { if (loopErr++ < 3) console.error(e); }
    try { draw(); } catch (e) { if (loopErr++ < 3) console.error(e); }
    try { drawTitle(t / 1000); } catch (e) {}
  }
  const jobs = [], ess = [];
  // 이야기 순서 (먼저 가는 장면부터 받음)
  const ROUTE = ['kindergarten', 'kindergarten_front', 'village_road', 'potato_field', 'sheep_hill', 'hill_top', 'village_market', 'forest_path', 'antique_shop_outside', 'antique_shop', 'hero_house'];
  const mapPrio = id => { const i = ROUTE.indexOf(id); return id === START.map ? 1 : 2 + (i < 0 ? 9 : i) * 0.1; };
  const bgPrio = bg => Math.min(...Object.keys(MAPS).filter(id => MAPS[id].bg === bg).map(mapPrio));
  const J = (pr, key, src, soft) => { let pm = load(key, src, pr); if (soft) pm = pm.catch(() => {}); jobs.push(pm); if (pr <= 1) ess.push(pm); return pm; };
  // 움직임을 굳힌 맵은 굳힌 바탕만 받음 (원본까지 두 번 받지 않게) — #fx 편집 때만 원본
  const BAKED_BG = {};
  if (!FXED && typeof FXBAKE !== 'undefined') Object.keys(FXBAKE).forEach(id => { if (MAPS[id]) BAKED_BG[MAPS[id].bg] = id; });
  J(0, 'cover', 'assets/cards/front_cover.webp', true); J(0.5, 'fx:cover', 'assets/fx/front_cover.png', true);
  new Set(Object.values(MAPS).map(m => m.bg)).forEach(bg => {
    const pr = bgPrio(bg);
    if (BAKED_BG[bg]) J(pr, 'bg:' + bg, `assets/fxbake/${BAKED_BG[bg]}_bg.webp`).then(() => { IMG[`fxb:${BAKED_BG[bg]}:bg`] = IMG['bg:' + bg]; });
    else J(pr, 'bg:' + bg, `assets/bg/${bg}.webp`);
    J(pr + 0.05, 'fx:' + bg, `assets/fx/${bg}.png`, true);
  });
  Object.values(LOOKS).forEach(l => { J(1, 'char:' + l.char, `assets/chars/${l.char}@4x.webp`); J(1, 'face:' + l.face, `assets/faces/${l.face}.png`); });
  ['campfire', 'logs'].forEach(n => J(2.3, 'prop:' + n, `assets/props/${n}.png`));
  ['base', 'flame', 'smoke', 'front'].forEach(n => J(2.3, 'cf:' + n, `assets/props/campfire/${n}.png`, true));
  if (typeof FXBAKE !== 'undefined') Object.keys(FXBAKE).forEach(id => {
    if (FXED) J(mapPrio(id), `fxb:${id}:bg`, `assets/fxbake/${id}_bg.webp`, true);
    J(mapPrio(id) + 0.05, `fxb:${id}:pc`, `assets/fxbake/${id}_pc.webp`, true);
  });
  Object.values(FX).forEach(f => f.layer && J(2.9, 'layer:' + f.layer.img, `assets/layers/${f.layer.img}.png`, true));
  CARDS.forEach((c, i) => J(c === START.intro.card ? 1 : 2.05 + i * 0.1, 'card:' + c, `assets/cards/${c}.webp`));
  const spPrio = {};
  NPCS.forEach(n => [...(n.sprites || []), typeof n.sprite === 'string' ? n.sprite : null].filter(Boolean).forEach(sp => { spPrio[sp] = Math.min(spPrio[sp] ?? 9, mapPrio(n.map)); }));
  Object.keys(spPrio).forEach(sp => J(spPrio[sp], 'npc:' + sp, `assets/npc/${sp}.webp`).catch(() => console.warn('그림 없음:', sp)));
  // 그 장면의 그림이 다 왔는지 (아직이면 장면 전환을 어둡게 잠깐 멈추고 기다림)
  function mapAssets(id) {
    const m = MAPS[id]; if (!m) return Promise.resolve();
    const keys = ['bg:' + m.bg, 'fx:' + m.bg, `fxb:${id}:pc`];
    NPCS.filter(n => n.map === id).forEach(n => [...(n.sprites || []), typeof n.sprite === 'string' ? n.sprite : null].filter(Boolean).forEach(sp => keys.push('npc:' + sp)));
    return Promise.all(keys.map(k => (LOADP[k] || Promise.resolve()).catch(() => {})));
  }
  // ---------------- 시작 화면 ----------------
  const tcv = $('title-cv'), tctx = tcv.getContext('2d');
  function drawTitle(t) {
    if ($('title').hidden || !IMG.cover) return;
    const im = IMG.cover;
    if (tcv.width !== im.width) { tcv.width = im.width; tcv.height = im.height; tcv.style.background = 'none'; }
    const c = FXON && BGFX.ok && IMG['fx:cover'] && BGFX.render(im, IMG['fx:cover'], [0, 0, im.width, im.height], t, { outdoor: true, maxW: 1200 });
    tctx.drawImage(c || im, 0, 0, tcv.width, tcv.height);
  }
  document.title = GAME_TITLE;
  const brAt = GAME_TITLE.lastIndexOf(' ');   // 제목은 두 줄로: '제가 누군지 / 아세요?'
  [...GAME_TITLE].forEach((c, i) => {
    if (i === brAt) { $('title-name').appendChild(document.createElement('br')); return; }
    const sp = document.createElement('span'); sp.className = 'ch'; sp.textContent = c === ' ' ? '\u00a0' : c;
    sp.style.animationDelay = (0.25 + i * 0.07) + 's'; $('title-name').appendChild(sp);
  });
  for (let i = 0; i < 18; i++) {   // 꽃잎·잎사귀가 천천히 날림
    const p = document.createElement('i');
    p.className = i % 5 === 0 ? 'leaf' : i % 3 === 0 ? 'pink' : '';
    p.style.left = (Math.random() * 100) + '%';
    p.style.animationDuration = (11 + Math.random() * 10) + 's';
    p.style.animationDelay = (-Math.random() * 20) + 's';
    p.style.scale = (0.7 + Math.random() * 0.6).toFixed(2);
    $('petals').appendChild(p);
  }
  let loaded = 0;
  jobs.forEach(j => j.then(() => { loaded++; $('load-bar').style.width = (loaded / jobs.length * 100) + '%'; }, () => {}));

  const T = { state: 'loading', sel: 0, panel: null };
  const tBtns = () => [...document.querySelectorAll(T.panel ? '#tpanel .pbtn' : '#tmenu .tbtn')].filter(b => !b.hidden && !b.disabled);
  function tMark() { tBtns().forEach((b, i) => b.classList.toggle('sel', i === T.sel)); }
  function tMusic() {   // 브라우저는 첫 입력 뒤에만 소리를 낼 수 있어요
    if (T.music || T.state !== 'menu') return; T.music = true;
    if (AC) AC.resume();
    playBgm('morning');
  }
  function tPanel(kind) {
    const el = $('tpanel');
    T.panel = kind; T.sel = 0;
    el.innerHTML = ''; el.append($('t-' + kind).content.cloneNode(true));
    if (kind === 'help') el.append($('help').querySelector('table').cloneNode(true));
    if (kind === 'sound') { bindVol(el); applyVolume(); }
    el.classList.toggle('wide', kind === 'album');
    if (kind === 'album') {
      let sn = {}; try { sn = JSON.parse(localStorage.getItem('whoami-seen') || '{}'); } catch (e) {}
      const grid = document.createElement('div'); grid.className = 'album';
      const n = CARDS.filter(c => sn[c]).length;
      el.querySelector('.q').textContent = `이야기 속 장면 ${n} / ${CARDS.length}장을 모았어요`;
      CARDS.forEach(c => {
        const d = document.createElement('div');
        if (sn[c]) {
          d.className = 'pic'; d.style.backgroundImage = `url(assets/cards/${c}.webp)`;
          d.onclick = e => { e.stopPropagation(); $('card-img').src = `assets/cards/${c}.webp`; $('card-img').classList.toggle('clear', CARD_PNG.includes(c));
            $('card-text').textContent = sn[c]; $('card').hidden = false; $('card').style.zIndex = 11; playSfx('page', 0.4);
            $('card').onclick = ev => { ev.stopPropagation(); $('card').hidden = true; $('card').style.zIndex = ''; $('card').onclick = null; }; };
        } else { d.className = 'pic locked'; d.textContent = '?'; }
        grid.append(d);
      });
      el.append(grid);
    }
    const row = document.createElement('div'); row.className = kind === 'new' ? 'row' : '';
    const mk = (t, act) => { const b = document.createElement('button'); b.className = 'pbtn paper'; b.textContent = t; b.dataset.a = act; b.onclick = e => { e.stopPropagation(); tPanelAct(act); }; row.append(b); };
    if (kind === 'new') { mk('처음부터 하기', 'go'); mk('취소', 'back'); T.sel = 1; }
    else { mk('돌아가기', 'back'); row.style.marginTop = '14px'; }
    el.append(row);
    el.hidden = false; $('tmenu').hidden = true; tMark(); playSfx('click', 0.35);
  }
  function tPanelAct(a) {
    if (a && a.startsWith('mp:')) return mpAct(a);
    if (a === 'back' && T.panel && T.panel !== 'new') NET.leave();
    if (a === 'go') { try { localStorage.removeItem(SAVE_KEY); } catch (e) {} begin(false); return; }
    const was = T.panel; T.panel = null; $('tpanel').hidden = true; $('tmenu').hidden = false;
    T.sel = Math.max(0, tBtns().findIndex(b => b.dataset.t === was)); tMark(); playSfx('click', 0.3);
  }
  function tChoose(t) {
    if (t === 'continue') begin(true);
    else if (t === 'new') mpMode();
    else if (t === 'full') toggleFull();
    else tPanel(t);
  }
  document.querySelectorAll('#tmenu .tbtn').forEach(b => {
    b.onclick = e => { e.stopPropagation(); tChoose(b.dataset.t); };
    b.onpointerenter = () => { T.sel = tBtns().indexOf(b); tMark(); };
  });
  $('title').addEventListener('pointerdown', () => tMusic());
  $('tpanel').addEventListener('click', e => e.stopPropagation());
  addEventListener('keydown', e => {
    if (S.started || T.state === 'loading') return;
    if (e.target && (e.target.type === 'range' || e.target.tagName === 'INPUT')) return;
    const c = e.code;
    tMusic();
    const bs = tBtns();
    if (c === 'ArrowDown' || c === 'KeyS' || c === 'ArrowRight' && T.panel === 'new') { T.sel = (T.sel + 1) % bs.length; tMark(); playSfx('click', 0.2); }
    else if (c === 'ArrowUp' || c === 'KeyW' || c === 'ArrowLeft' && T.panel === 'new') { T.sel = (T.sel + bs.length - 1) % bs.length; tMark(); playSfx('click', 0.2); }
    else if ((c === 'Space' || c === 'Enter' || c === 'KeyZ') && !e.repeat && bs[T.sel]) {
      if (T.panel) tPanelAct(bs[T.sel].dataset.a); else tChoose(bs[T.sel].dataset.t);
    }
    else if (c === 'Escape' && T.panel) tPanelAct('back');
  });

  function begin(fromSave) {
    if (S.started || T.waiting) return;
    if (!ALLDONE) {   // 아직 받는 중이면 진행 막대를 보여 주고 끝나면 바로 시작
      T.waiting = true; ensureFull();
      $('tmenu').hidden = true; $('loading').hidden = false; $('title-hint').textContent = '그림책을 펼치는 중…';
      ALL.then(() => { T.waiting = false; begin(fromSave); });
      return;
    }
    ensureFull();
    S.started = true; $('title').classList.add('out'); setTimeout(() => $('title').hidden = true, 700);
    for (const k in keys) keys[k] = false; for (const k in pressed) pressed[k] = false;
    const sv = fromSave && loadSave();
    if (sv && !sv.st.ended) {
      S.st = sv.st; S.look = sv.look;
      if (S.st.notes.length || S.st.step >= 3) $('btn-note').hidden = false;
      G.goal(sv.goal);
      S.map = MAPS[sv.map]; S.mapId = sv.map;
      S.hero.x = sv.x; S.hero.y = sv.y; $('place').textContent = S.map.name; playBgm(S.map.bgm); if (AC) AC.resume();
      clampHero(); updateCamera(true);
      showHud(); showBanner(S.map.name); tutResume();
      return;
    }
    if (!MP.on) try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    S.look = START.look;
    playBgm(MAPS[START.map].bgm);
    if (AC) AC.resume();
    run(async G => {
      await G.card(START.intro.card, START.intro.text);
      showHud();
      enterMap(START.map, START.at, START.dir);
      G.goal(START.goal);
      S.st.tut = 0; tutResume();
      save();
    });
  }
  const ALL = Promise.all(ess);   // 시작에 필요한 것만 (나머지는 노는 동안 계속 받음)
  let ALLDONE = false; ALL.then(() => { ALLDONE = true; });
  const EVERY = Promise.all(jobs.map(j => j.catch(() => {})));
  // 표지만 오면 바로 메뉴를 보여 주고, 나머지는 메뉴를 보는 동안 계속 받음
  Promise.race([ALL, Promise.all([IMG.cover ? 0 : new Promise(r => { const iv = setInterval(() => { if (IMG.cover) { clearInterval(iv); r(); } }, 50); }),
    new Promise(r => setTimeout(r, 900))])]).then(() => {
    const sv = loadSave();
    if (sv && !sv.st.ended && MAPS[sv.map]) {
      $('btn-continue').disabled = false;
      $('save-info').textContent = `${MAPS[sv.map].name} · 이야기 ${Math.round(Math.min(1, sv.st.step / 12) * 100)}%`;
    }
    $('title').classList.add('ready');
    setTimeout(() => {
      $('loading').hidden = true; $('tmenu').hidden = false; T.state = 'menu';
      T.sel = $('btn-continue').disabled ? 0 : 1; tMark();
    }, 350);
  });
  ALL.catch(err => { $('loading').hidden = false; $('loading').classList.add('err'); $('title-hint').textContent = err.message; });
  setInterval(() => { if (S.started && S.map && !S.st.ended) save(); }, 3000);
  requestAnimationFrame(loop);
})();
