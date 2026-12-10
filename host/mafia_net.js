// 교사 화면(Godot) <-> 학생 휴대폰(PeerJS) 연결 다리. 학생 화면(index.html)과 같은 규칙을 씀.
(function(){
  const params = new URLSearchParams(location.search);
  const DEMO = params.get('demo') === '1';
  const MOCK = params.get('mock') === '1' || DEMO;
  const PREFIX = 'classmafia-kr-v1-';
  const q = [];
  let conns = {}, peer = null, tries = 0, bc = null, stopped = false;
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
      if (!window.Peer) { ev({type:'error', text:'통신 라이브러리를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'}); return; }
      const open = () => {
        if (stopped) return;
        peer = new Peer(PREFIX + code, {debug:1});
        peer.on('open', () => { tries = 0; ev({type:'ready'}); });
        peer.on('connection', conn => {
          conns[conn.peer] = conn;
          conn.on('data', d => ev({type:'msg', cid:conn.peer, msg:d}));
          conn.on('close', () => { if (conns[conn.peer] === conn) delete conns[conn.peer]; ev({type:'drop', cid:conn.peer}); });
          conn.on('error', () => {});
        });
        peer.on('disconnected', () => { try { if (!stopped) peer.reconnect(); } catch(e){} });
        peer.on('error', e => {
          if (e.type === 'unavailable-id' && tries++ < 8) { try { peer.destroy(); } catch(_){} setTimeout(open, 4000); ev({type:'error', text:'방을 다시 여는 중… (' + tries + ')'}); }
          else if (e.type !== 'peer-unavailable') ev({type:'error', text:'연결 오류: ' + e.type});
        });
      };
      open();
    },
    stop(){ stopped = true; try { if (peer) peer.destroy(); } catch(e){} peer = null; conns = {}; if (bc) { bc.close(); bc = null; } },
    poll(){ if (!q.length) return ''; const s = JSON.stringify(q); q.length = 0; return s; },
    sendMany(json){
      let arr; try { arr = JSON.parse(json); } catch(e){ return; }
      for (const [cid, msg] of arr) {
        if (bots[cid]) { if (msg && msg.t === 'state') { const b = bots[cid]; later(0, () => botOnState(b, msg.v)); } continue; }
        if (MOCK) { if (bc) bc.postMessage({to:cid, msg}); continue; }
        const c = conns[cid]; if (c && c.open) try { c.send(msg); } catch(e){}
      }
    },
    speak(t, interrupt){ speakNow(t, !!interrupt); },
    joinURL(code){
      return new URL('../check.html', location.href).href; // 임시: 웨일북 연결 점검용 QR (다 쓰면 이 줄 지우기)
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
