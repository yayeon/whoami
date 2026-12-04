// ------------------------------------------------------------
//  친구와 하기: 방 코드로 두 기기를 직접 연결 (서버 없음)
//  - 실제: PeerJS(무료 연결 도우미)로 WebRTC 연결. 처음 '친구와 하기'를 누를 때만 받아 옴
//  - 시험용: 주소에 ?net=local → 같은 브라우저의 두 탭끼리 BroadcastChannel 로 연결
// ------------------------------------------------------------
const NET = (() => {
  const PREFIX = 'whoami-yayeon-';
  const LIBS = ['https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js', 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js'];
  const N = { role: null, code: null, connected: false, peer: null, conn: null, bc: null, handlers: {},
    local: /[?&]net=local/.test(location.search) };
  const emit = (t, d) => (N.handlers[t] || []).forEach(f => { try { f(d); } catch (e) { console.error(e); } });
  N.on = (t, f) => (N.handlers[t] = N.handlers[t] || []).push(f);
  N.send = (t, d) => {
    if (!N.connected) return;
    const msg = { t, d };
    try { if (N.bc) N.bc.postMessage({ from: N.role, msg }); else if (N.conn && N.conn.open) N.conn.send(msg); } catch (e) { console.warn(e); }
  };
  const friendly = e => {
    const t = e && e.type;
    if (t === 'peer-unavailable') return new Error('방을 찾지 못했어요. 코드를 다시 확인해 주세요.');
    if (t === 'network' || t === 'server-error' || t === 'socket-error') return new Error('연결 서버에 닿지 못했어요. 인터넷 연결을 확인해 주세요.');
    if (t === 'browser-incompatible') return new Error('이 브라우저에서는 친구와 하기가 안 돼요.');
    return e instanceof Error ? e : new Error('연결하지 못했어요. 잠시 뒤 다시 해 주세요.');
  };
  function loadLib(i = 0) {
    if (window.Peer) return Promise.resolve();
    if (i >= LIBS.length) return Promise.reject(new Error('연결 도구를 받지 못했어요. 인터넷 연결을 확인해 주세요.'));
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = LIBS[i];
      s.onload = res; s.onerror = () => loadLib(i + 1).then(res, rej);
      document.head.appendChild(s);
    });
  }
  function lost() { if (!N.connected) return; N.connected = false; emit('close'); }
  function bindConn(c) {
    N.conn = c;
    c.on('open', () => { N.connected = true; emit('open'); });
    c.on('data', m => m && m.t && emit(m.t, m.d));
    c.on('close', lost); c.on('error', lost);
  }
  const newCode = () => String(Math.floor(1000 + Math.random() * 9000));

  N.host = async () => {
    N.role = 'host';
    if (N.local) {
      N.code = newCode(); N.bc = new BroadcastChannel(PREFIX + N.code);
      N.bc.onmessage = e => { const { from, msg } = e.data || {}; if (from !== 'guest') return;
        if (msg.t === 'hello') { if (N.connected) return; N.connected = true; N.bc.postMessage({ from: 'host', msg: { t: 'welcome' } }); emit('open'); return; }
        if (msg.t === 'bye') return lost();
        emit(msg.t, msg.d); };
      return N.code;
    }
    await loadLib();
    for (let tries = 0; ; tries++) {
      const code = newCode();
      try {
        await new Promise((res, rej) => {
          const p = new Peer(PREFIX + code, { debug: 0 });
          p.on('open', () => { N.peer = p; res(); });
          p.on('error', e => { if (!N.peer) { p.destroy(); rej(e); } else emit('error', friendly(e)); });
        });
        N.code = code; break;
      } catch (e) { if (e.type !== 'unavailable-id' || tries > 5) throw friendly(e); }
    }
    N.peer.on('connection', c => {
      if (N.conn) { c.on('open', () => { c.send({ t: 'full' }); setTimeout(() => c.close(), 400); }); return; }
      bindConn(c);
    });
    N.peer.on('disconnected', () => { try { N.peer.reconnect(); } catch (e) {} });
    return N.code;
  };

  N.join = async code => {
    N.role = 'guest'; N.code = code;
    if (N.local) {
      N.bc = new BroadcastChannel(PREFIX + code);
      return new Promise((res, rej) => {
        const to = setTimeout(() => rej(new Error('방을 찾지 못했어요. 코드를 다시 확인해 주세요.')), 4000);
        N.bc.onmessage = e => { const { from, msg } = e.data || {}; if (from !== 'host') return;
          if (msg.t === 'welcome') { clearTimeout(to); N.connected = true; emit('open'); res(); return; }
          emit(msg.t, msg.d); };
        N.bc.postMessage({ from: 'guest', msg: { t: 'hello' } });
      });
    }
    await loadLib();
    return new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error('방을 찾지 못했어요. 코드를 다시 확인해 주세요.')), 15000);
      const p = new Peer({ debug: 0 }); N.peer = p;
      p.on('open', () => {
        const c = p.connect(PREFIX + code, { reliable: true });
        bindConn(c);
        c.on('open', () => { clearTimeout(to); res(); });
      });
      p.on('error', e => { clearTimeout(to); if (!N.connected) rej(friendly(e)); });
    });
  };

  N.leave = () => {
    try { if (N.bc) { N.bc.postMessage({ from: N.role, msg: { t: 'bye' } }); N.bc.close(); } } catch (e) {}
    try { if (N.conn) N.conn.close(); } catch (e) {}
    try { if (N.peer) N.peer.destroy(); } catch (e) {}
    Object.assign(N, { role: null, code: null, connected: false, peer: null, conn: null, bc: null });
  };
  addEventListener('pagehide', () => { if (N.role) N.leave(); });
  return N;
})();
