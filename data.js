/* 바이낸스 공개 시세를 받아 이 브라우저에 저장해 둔다 (IndexedDB). API 키·로그인·서버 없음.
 * 처음 열 때 15분봉(시가·고가·저가·종가·거래량) 약 33만 개(현물 2017-08 ~ 2019-10, 선물 2019-09 ~ 지금)를 받고, 그다음부터는 새로 나온 봉만 받는다.
 * 받다가 끊기면 받은 데까지 저장해 두고 다음에 이어서 받는다.
 */
(function (root) {
  'use strict';
  const DAY = 86400000, BAR = 900000, CHUNK = 1000, VER = 2;   // 2: 거래량(v)도 저장
  const SRC = {
    spot: { url: 'https://api.binance.com/api/v3/klines', from: Date.UTC(2017, 7, 17), to: Date.UTC(2019, 9, 2) },
    fut: { url: 'https://fapi.binance.com/fapi/v1/klines', from: Date.UTC(2019, 8, 8), to: 0 },
  };
  const FUND = 'https://fapi.binance.com/fapi/v1/fundingRate';
  const DBNAME = 'breakout-backtest', STORE = 'kv';

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const blank = n => { const a = new Float64Array(n); a.fill(NaN); return a; };

  // ---- 저장소: 못 쓰면(사생활 보호 창 등) null 로 두고 저장 없이 계산한다
  function openDB() {
    return new Promise(res => {
      try {
        const r = indexedDB.open(DBNAME, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE);
        r.onsuccess = () => res(r.result);
        r.onerror = r.onblocked = () => res(null);
      } catch (e) { res(null); }
    });
  }
  function get(db, k) {
    return new Promise(res => {
      if (!db) return res(null);
      try { const q = db.transaction(STORE).objectStore(STORE).get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }
      catch (e) { res(null); }
    });
  }
  function put(db, k, v) {
    return new Promise(res => {
      if (!db) return res(false);
      try {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(v, k);
        tx.oncomplete = () => res(true);
        tx.onerror = tx.onabort = () => res(false);
      } catch (e) { res(false); }
    });
  }

  // 바이낸스가 요청이 많다고 하면(429) 모든 요청을 함께 1분 멈췄다가 잇는다. 418(주소를 잠시 막음)이면 바로 그만둔다
  let pauseUntil = 0, notify = null;
  async function getJSON(url) {
    let wait = 1500;
    for (let a = 0; ; a++) {
      const left = pauseUntil - Date.now();
      if (left > 0) await sleep(left);
      let r = null;
      try { r = await fetch(url, { cache: 'no-store' }); } catch (e) { /* 연결 문제: 아래에서 다시 */ }
      if (r && r.status === 418) throw new Error('바이낸스가 이 인터넷 주소의 요청을 잠시 막았습니다. 몇 분 뒤 다시 열어 주세요');
      if (r && r.status === 429) {
        if (a >= 4) throw new Error('바이낸스가 요청이 많다고 거절했습니다. 몇 분 뒤 다시 열어 주세요');
        if (pauseUntil <= Date.now()) {
          pauseUntil = Date.now() + 61000;
          if (notify) notify('바이낸스가 요청이 많다고 해서 1분 쉬었다가 이어서 받습니다');
        }
        continue;
      }
      if (r && r.ok) return r.json();
      if (a >= 4) throw new Error(r ? 'HTTP ' + r.status : '인터넷 연결을 확인해 주세요');
      await sleep(wait);
      wait = Math.min(wait * 2, 12000);
    }
  }

  // k 개씩 동시에. 하나라도 끝내 실패하면 나머지는 새로 시작하지 않고, 받는 중인 것이 끝난 뒤 실패를 알린다
  async function pool(items, k, fn) {
    let i = 0, failed = null;
    const worker = async () => {
      while (i < items.length && !failed) {
        const it = items[i++];
        try { await fn(it); } catch (e) { failed = failed || e; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(k, items.length) }, worker));
    if (failed) throw failed;
  }

  // 저장해 둔 앞부분을 꺼내고, 나머지를 1,000봉씩 받을 계획
  async function plan(db, key, now) {
    const s = SRC[key], t0 = Math.floor(s.from / DAY) * DAY;
    const end = s.to || (Math.floor(now / BAR) + 1) * BAR;   // 이 시각 전에 시작한 봉까지
    const n = Math.round((end - t0) / BAR);
    const p = { key, url: s.url, fixed: !!s.to, t0, end, n, have: 0, o: blank(n), h: blank(n), l: blank(n), c: blank(n), v: new Float32Array(n) };
    const old = await get(db, key);
    if (old && old.ver === VER && old.t0 === t0 && old.n > 0) {
      const m = Math.min(old.n, n);
      p.o.set(old.o.subarray(0, m)); p.h.set(old.h.subarray(0, m)); p.l.set(old.l.subarray(0, m)); p.c.set(old.c.subarray(0, m)); p.v.set(old.v.subarray(0, m));
      p.have = m;
    }
    p.starts = [];
    for (let i = p.have; i < n; i += CHUNK) p.starts.push(i);
    p.next = p.have;            // 여기까지는 빈틈없이 받았다
    p.got = new Set();
    p.todo = n - p.have;
    return p;
  }

  // 다 끝난 봉까지만 저장한다 (지금 진행 중인 봉과 끝쪽 빈 봉은 다음에 다시 받음)
  async function save(db, p, now) {
    let closed = p.fixed ? p.n : Math.min(p.n, Math.floor((now - 5000 - p.t0) / BAR));
    while (closed > 0 && isNaN(p.c[closed - 1])) closed--;
    if (closed <= p.have) return true;
    return put(db, p.key, { ver: VER, t0: p.t0, n: closed, at: now,
                            o: p.o.slice(0, closed), h: p.h.slice(0, closed), l: p.l.slice(0, closed), c: p.c.slice(0, closed), v: p.v.slice(0, closed) });
  }

  // 격자 끝의 빈 봉(아직 안 나온 봉)을 잘라 계산용 격자로
  function finish(p, upto) {
    let n = Math.min(upto, p.n);
    while (n > 0 && isNaN(p.c[n - 1])) n--;
    return { t0: p.t0, o: p.o.slice(0, n), h: p.h.slice(0, n), l: p.l.slice(0, n), c: p.c.slice(0, n), v: p.v.slice(0, n), fund: new Float64Array(n) };
  }

  async function fundingList(db) {
    const old = await get(db, 'fund');
    const list = old && old.v === VER ? old.list.slice() : [];
    let since = list.length ? list[list.length - 1][0] + 1 : Date.UTC(2019, 8, 1);
    for (let guard = 0; guard < 50; guard++) {
      const rows = await getJSON(FUND + '?symbol=BTCUSDT&limit=1000&startTime=' + since);
      for (const d of rows) list.push([+d.fundingTime, +d.fundingRate]);
      if (rows.length < 1000) break;
      since = +rows[rows.length - 1].fundingTime + 1;
    }
    await put(db, 'fund', { v: VER, list, at: Date.now() });
    return list;
  }

  // onProgress(받은 봉, 받을 봉). 돌려주는 값: { spot, fut (계산용 격자), info }
  async function load(onProgress) {
    const db = await openDB(), now = Date.now();
    const plans = [await plan(db, 'spot', now), await plan(db, 'fut', now)];
    const total = plans.reduce((a, p) => a + p.todo, 0);
    const info = { stored: !!db, total, error: null };
    let done = 0, spotCut = false;
    notify = note => { if (onProgress) onProgress(done, total, note); };
    if (onProgress) onProgress(0, total, '');
    const jobs = [];
    for (const p of plans) for (const i of p.starts) jobs.push([p, i]);
    let fund = null;
    try {
      await pool(jobs, 4, async ([p, i]) => {
        const st = p.t0 + i * BAR, en = Math.min(p.t0 + (i + CHUNK) * BAR, p.end) - 1;
        const rows = await getJSON(p.url + '?symbol=BTCUSDT&interval=15m&limit=' + CHUNK + '&startTime=' + st + '&endTime=' + en);
        for (const r of rows) {
          const k = Math.round((r[0] - p.t0) / BAR);
          if (k >= 0 && k < p.n) { p.o[k] = +r[1]; p.h[k] = +r[2]; p.l[k] = +r[3]; p.c[k] = +r[4]; p.v[k] = +r[5]; }
        }
        p.got.add(i);
        while (p.got.has(p.next)) { p.got.delete(p.next); p.next = Math.min(p.n, p.next + CHUNK); }
        done += Math.min(CHUNK, p.n - i);
        if (onProgress) onProgress(done, total, '');
      });
      fund = await fundingList(db);
    } catch (e) {
      // 다 못 받았으면 빈틈없이 받은 데까지만 쓰고 저장한다 (다음에 그 뒤부터 받음). 펀딩비는 저장해 둔 것
      info.error = e && e.message ? e.message : String(e);
      if (!fund) { const old = await get(db, 'fund'); fund = old && old.v === VER ? old.list : []; }
      spotCut = plans[0].next < plans[0].n;
      for (const p of plans) p.n = p.next;
    } finally {
      notify = null;
    }
    for (const p of plans) await save(db, p, now);
    // 현물이 중간에 끊겼으면 2019-09 이전은 계산하지 않는다 (받은 데까지는 저장해 둠)
    const spot = finish(plans[0], spotCut ? 0 : plans[0].n), fut = finish(plans[1], plans[1].n);
    if (!fut.o.length) throw new Error(info.error || '선물 시세가 없습니다');
    root.BTE.addFunding(fut, fund);
    info.spotTo = spot.o.length ? spot.t0 + (spot.o.length - 1) * BAR : null;
    info.futTo = fut.t0 + (fut.o.length - 1) * BAR;
    info.funding = fund.length;
    return { spot: spot.o.length ? spot : null, fut, fund, info };   // fund: [시각, 펀딩비] 목록 (내려받기용 원자료)
  }

  async function clear() {
    const db = await openDB();
    if (!db) return;
    for (const k of ['spot', 'fut', 'fund']) await put(db, k, null);
  }

  root.BTData = { load, clear };
}(typeof self !== 'undefined' ? self : this));
