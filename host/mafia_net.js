// 교사 화면(Godot) <-> 학생 웨일북 연결 다리. 학교망에서 막히는 직접 연결 대신 공개 중계 서버(MQTT)를 씀.
// 아주 작은 MQTT(웹소켓) 클라이언트: 학교망에서 막히는 직접 연결(WebRTC) 대신 공개 중계 서버로 메시지를 주고받음.
function MiniMQ(urls, handlers){
  const enc = new TextEncoder(), dec = new TextDecoder();
  let ws = null, ui = 0, open = false, pingT = null, stopped = false, pid = 1, fails = 0, buf = new Uint8Array(0);
  const subs = new Set();
  const cid = 'cm' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-3);
  const cat = arrs => { let n = 0; arrs.forEach(a => n += a.length); const o = new Uint8Array(n); let i = 0; arrs.forEach(a => { o.set(a, i); i += a.length; }); return o; };
  const str = s => { const b = enc.encode(s); return cat([new Uint8Array([b.length >> 8, b.length & 255]), b]); };
  const vlen = n => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; o.push(d); } while (n > 0); return new Uint8Array(o); };
  const pkt = (type, body) => cat([new Uint8Array([type]), vlen(body.length), body]);
  const send = u8 => { if (ws && ws.readyState === 1) ws.send(u8); };
  const sub = t => { const id = (pid++ & 0xffff) || 1; send(pkt(0x82, cat([new Uint8Array([id >> 8, id & 255]), str(t), new Uint8Array([0])]))); };
  function connect(){
    if (stopped) return;
    const url = urls[ui % urls.length];
    buf = new Uint8Array(0);
    try { ws = new WebSocket(url, 'mqtt'); } catch(e) { ui++; return retry(); }
    ws.binaryType = 'arraybuffer';
    const me = ws;
    const to = setTimeout(() => { if (!open && ws === me) { try { me.close(); } catch(e){} } }, 6000);
    ws.onopen = () => send(pkt(0x10, cat([str('MQTT'), new Uint8Array([4, 2, 0, 60]), str(cid)])));
    ws.onmessage = e => { buf = cat([buf, new Uint8Array(e.data)]); parse(); };
    ws.onerror = () => {};
    ws.onclose = () => {
      clearTimeout(to); if (ws !== me) return;
      const was = open; open = false; clearInterval(pingT);
      if (!was) ui++;
      if (handlers.state) handlers.state('closed');
      retry();
    };
  }
  function retry(){ if (!stopped) setTimeout(connect, 1200 + Math.min(fails++, 6) * 800); }
  function parse(){
    while (buf.length >= 2) {
      let mult = 1, val = 0, i = 1, b;
      do { if (i >= buf.length) return; b = buf[i++]; val += (b & 127) * mult; mult *= 128; } while (b & 128);
      if (buf.length < i + val) return;
      const type = buf[0], body = buf.slice(i, i + val); buf = buf.slice(i + val);
      const t = type >> 4;
      if (t === 2) {
        if (body[1] === 0) {
          open = true; fails = 0; subs.forEach(sub);
          clearInterval(pingT); pingT = setInterval(() => send(new Uint8Array([0xC0, 0])), 25000);
          if (handlers.state) handlers.state('open', urls[ui % urls.length]);
        }
      } else if (t === 3) {
        const qos = (type >> 1) & 3, tl = (body[0] << 8) | body[1];
        const topic = dec.decode(body.subarray(2, 2 + tl)); let p = 2 + tl;
        if (qos > 0) { send(pkt(0x40, body.slice(p, p + 2))); p += 2; }
        if (handlers.msg) handlers.msg(topic, dec.decode(body.subarray(p)));
      }
    }
  }
  connect();
  return {
    get open(){ return open; },
    subscribe(t){ subs.add(t); if (open) sub(t); },
    publish(t, s){ if (!open) return false; send(pkt(0x30, cat([str(t), enc.encode(s)]))); return true; },
    close(){ stopped = true; clearInterval(pingT); try { if (ws) ws.close(); } catch(e){} }
  };
}
const MQ_BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
const MQ_BASE = code => 'cmafia/v2/' + code;
// 교사 쪽: 두 중계 서버에 모두 붙어서, 학생이 어느 쪽으로 오든 받음. 학생 하트비트(ping)로 연결 끊김을 판단함.
function MQHost(code, on){
  const base = MQ_BASE(code), route = {}, seen = {};
  let readySent = false;
  const conns = MQ_BROKERS.map((u, bi) => MiniMQ([u], {
    state: s => { if (s === 'open' && !readySent) { readySent = true; on.ready(); } if (s === 'open') on.ready(); },
    msg: (topic, payload) => {
      let d; try { d = JSON.parse(payload); } catch(e) { return; }
      if (!d || !d.f || !d.m) return;
      const cid = String(d.f), m = d.m; route[cid] = bi;
      let s = seen[cid]; const now = Date.now();
      if (m.t === 'hello') { seen[cid] = {pid:m.pid, name:m.name, last:now, alive:true}; return on.msg(cid, m); }
      if (m.t === 'ping') {
        if (!s || !s.alive) { seen[cid] = {pid:m.pid, name:m.name, last:now, alive:true}; on.msg(cid, {t:'hello', pid:m.pid, name:m.name}); }
        else s.last = now;
        return;
      }
      if (s) { if (!s.alive) { s.alive = true; on.msg(cid, {t:'hello', pid:s.pid, name:s.name}); } s.last = now; }
      on.msg(cid, m);
    }
  }));
  conns.forEach(c => c.subscribe(base + '/h'));
  setTimeout(() => { if (!conns.some(c => c.open)) on.error('중계 서버에 접속하지 못했어요. 인터넷 연결을 확인해 주세요.'); }, 10000);
  const sweep = setInterval(() => { const now = Date.now(); for (const cid in seen) { const s = seen[cid]; if (s.alive && now - s.last > 25000) { s.alive = false; on.drop(cid); } } }, 4000);
  return {
    send(cid, msg){ const bi = route[cid]; if (bi == null) return; conns[bi].publish(base + '/c/' + cid, JSON.stringify(msg)); },
    stop(){ clearInterval(sweep); conns.forEach(c => c.close()); }
  };
}
// 학생 쪽: 중계 서버 A→B 순서로 시도. 보낸 뒤 7초 넘게 답이 없으면 '방을 찾는 중'으로 알림.
function MQClient(code, on){
  const base = MQ_BASE(code), cid = 'c' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  let lastTx = 0, lastRx = 0, noroom = false;
  const mq = MiniMQ(MQ_BROKERS, {
    state: s => on.status(s === 'open' ? 'open' : 'closed'),
    msg: (t, p) => { lastRx = Date.now(); let m; try { m = JSON.parse(p); } catch(e) { return; } if (noroom) { noroom = false; on.status('open'); } on.msg(m); }
  });
  mq.subscribe(base + '/c/' + cid);
  setInterval(() => { if (mq.open && lastTx > lastRx && Date.now() - lastTx > 7000 && !noroom) { noroom = true; on.status('noroom'); } }, 1500);
  return { send(msg){ if (mq.publish(base + '/h', JSON.stringify({f:cid, m:msg}))) lastTx = Date.now(); } };
}

(function(){
  const params = new URLSearchParams(location.search);
  const DEMO = params.get('demo') === '1';
  const MOCK = params.get('mock') === '1' || DEMO;
  const q = [];
  let host = null, bc = null, stopped = false;
  const ev = o => q.push(o);
  function speakNow(t, interrupt){
    try {
      if (!window.speechSynthesis) return;
      if (interrupt) speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(t); u.lang = 'ko-KR'; u.rate = 1;
      const v = speechSynthesis.getVoices().find(v => v.lang && v.lang.toLowerCase().startsWith('ko'));
      if (v) u.voice = v;
      speechSynthesis.speak(u);
    } catch(e){}
  }
  // ---------------- 연습 모드: 가짜 학생 + 자동 진행 ----------------
  const BOT_NAMES = ['김하늘','이도윤','박서아','최지호','정하린','강시우','조아라','윤준서'];
  const bots = {};
  const later = (ms, f) => setTimeout(f, ms);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = arr => arr[Math.floor(Math.random() * arr.length)];
  let autoKey = '';
  function botSend(cid, msg){ ev({type:'msg', cid, msg}); }
  function autoHost(v){
    // 교사 버튼을 대신 눌러 주는 자동 진행 (단계마다 한 번만)
    const alive = v.players.filter(p => p.alive);
    let key = v.phase + '#' + v.round, act = null, wait = 0;
    if (v.phase === 'lobby' && v.players.length >= BOT_NAMES.length) { act = 'start'; wait = 4000; }
    else if (v.phase === 'intro') { act = 'night'; wait = 6000; }
    else if (v.phase === 'night') {
      const allDone = Object.values(bots).every(b => !b.alive || b.doneKey === key);
      if (!allDone) return; act = 'morning'; wait = 3500; key += 'done';
    }
    else if (v.phase === 'morning') { act = 'discuss'; wait = 4000 + (v.ann ? v.ann.lines.length : 1) * 1600; }
    else if (v.phase === 'discuss') { act = 'vote'; wait = 9000; }
    else if (v.phase === 'voteResult') { act = (v.ann && v.ann.lines.some(l => l.indexOf('최후 변론') >= 0)) ? 'defense' : 'after'; wait = 9000; }
    else if (v.phase === 'defense') { act = 'judge'; wait = 7000; }
    else if (v.phase === 'judgeResult') { act = 'after'; wait = 9000; }
    if (!act || autoKey === key) return;
    autoKey = key;
    later(wait, () => ev({type:'debug', action:act}));
  }
  function botOnState(b, v){
    b.alive = v.me.alive;
    const key = v.phase + '#' + v.round;
    if (b.cid === Object.keys(bots)[0]) autoHost(v);
    if (b.actedKey === key || !v.me.alive) return;
    const others = v.players.filter(p => p.alive && p.id !== v.me.id);
    if (v.phase === 'night' && v.kind && !v.done) {
      b.actedKey = key;
      let t;
      if (v.kind === 'kill') { const c = others.filter(p => !(v.mates || []).includes(p.id)); c.sort((x, y) => x.num - y.num); t = c[(v.round * 3) % c.length].id; }
      else if (v.kind === 'heal') t = pick(v.players.filter(p => p.alive)).id;
      else if (v.kind === 'scoop') t = Math.random() < 0.5 ? 'pass' : pick(others).id;
      else t = pick(others).id;
      later(rnd(1500, 7000), () => { botSend(b.cid, {t:'night', target:t}); b.doneKey = key; });
    } else if (v.phase === 'night' && v.done) { b.doneKey = key; }
    else if (v.phase === 'vote' && !v.myVote) {
      b.actedKey = key;
      // 마피아 아닌 학생은 조금씩 의심을 모아 가도록: 번호 기준으로 표가 몰리게
      const sorted = others.slice().sort((x, y) => ((x.num * 7 + v.round * 3) % 11) - ((y.num * 7 + v.round * 3) % 11));
      const t = Math.random() < 0.12 ? 'skip' : (Math.random() < 0.65 ? sorted[0].id : pick(others).id);
      later(rnd(1500, 7500), () => botSend(b.cid, {t:'vote', target:t}));
    } else if (v.phase === 'judge' && v.accused !== v.me.id && (v.myJudge === null || v.myJudge === undefined)) {
      b.actedKey = key;
      later(rnd(1200, 5000), () => botSend(b.cid, {t:'judge', yes: Math.random() < 0.7}));
    }
  }
  function startBots(){
    BOT_NAMES.forEach((n, i) => later(2500 + i * 900, () => {
      const cid = 'bot' + i; bots[cid] = {cid, alive:true, actedKey:'', doneKey:''};
      botSend(cid, {t:'hello', pid:'botpid' + i, name:n});
    }));
  }

  window.MafiaNet = {
    mock: MOCK,
    demo: DEMO,
    start(code){
      stopped = false;
      if (DEMO) { startBots(); setTimeout(() => ev({type:'ready'}), 0); return; }
      if (MOCK) {
        bc = new BroadcastChannel('km-' + code);
        bc.onmessage = e => { const d = e.data; if (d && d.to === 'host') ev({type:'msg', cid:d.from, msg:d.msg}); };
        setTimeout(() => ev({type:'ready'}), 0);
        return;
      }
      host = MQHost(code, {
        ready: () => ev({type:'ready'}),
        error: t => ev({type:'error', text:t}),
        drop: cid => ev({type:'drop', cid}),
        msg: (cid, m) => ev({type:'msg', cid, msg:m})
      });
    },
    stop(){ stopped = true; if (host) { host.stop(); host = null; } if (bc) { bc.close(); bc = null; } },
    poll(){ if (!q.length) return ''; const s = JSON.stringify(q); q.length = 0; return s; },
    sendMany(json){
      let arr; try { arr = JSON.parse(json); } catch(e){ return; }
      for (const [cid, msg] of arr) {
        if (bots[cid]) { if (msg && msg.t === 'state') { const b = bots[cid]; later(0, () => botOnState(b, msg.v)); } continue; }
        if (MOCK) { if (bc) bc.postMessage({to:cid, msg}); continue; }
        if (host) host.send(cid, msg);
      }
    },
    speak(t, interrupt){ speakNow(t, !!interrupt); },
    joinURL(code){
      const u = new URL('../index.html', location.href);
      u.search = '?join=' + code + (MOCK ? '&mock=1' : '');
      return u.href;
    },
    qr(text){
      try {
        if (!window.QRCode) return '';
        const d = document.createElement('div');
        new QRCode(d, {text, width:600, height:600, colorDark:'#141b3c', colorLight:'#ffffff', correctLevel:QRCode.CorrectLevel.M});
        const cv = d.querySelector('canvas');
        return cv ? cv.toDataURL('image/png') : '';
      } catch(e){ return ''; }
    },
    save(s){ if (DEMO) return; try { localStorage.setItem('km-host-godot', s); } catch(e){} },
    load(){ if (DEMO) return ''; try { return localStorage.getItem('km-host-godot') || ''; } catch(e){ return ''; } },
    clear(){ try { localStorage.removeItem('km-host-godot'); } catch(e){} },
    // 테스트용: 페이지에서 MafiaNet.debug('start') 처럼 버튼과 같은 동작을 넣을 수 있음
    debug(action, arg){ ev({type:'debug', action, arg}); }
  };
  if (window.speechSynthesis) { try { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => {}; } catch(e){} }
})();
