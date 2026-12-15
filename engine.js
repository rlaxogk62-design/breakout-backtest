/* 변동성 돌파 단타 백테스트 계산 — 화면(브라우저)과 검산(Node)이 같이 쓴다.
 *
 * 파이썬 검증 스크립트 breakout_early.py 의 prep · breakout · side_pnl · stats 를 옮겼다.
 * 손절 · 익절 · 보유 시간을 끄면(처음 값) 파이썬과 거래 단위로 같은 값을 낸다.
 * 하루 = UTC 0시(한국 오전 9시)부터. 2019-10-01 전 날은 현물 15분봉, 그날부터는 선물 15분봉으로 거래한다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BTE = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 86400000, BAR = 900000, PER = 96, MMR = 0.004;
  const SWITCH = Date.UTC(2019, 9, 1) / DAY;               // 이날부터 선물 가격
  const dayOf = s => Date.parse(s + 'T00:00:00Z') / DAY;  // 'YYYY-MM-DD' → 날 번호 (한국 9시에 시작하는 날)

  function blank(n) { const a = new Float64Array(n); a.fill(NaN); return a; }

  // [시각, 시가, 고가, 저가, 종가] 줄 → 15분 격자. 첫 봉이 있는 날 UTC 0시부터 마지막 봉까지, 빈 봉은 NaN
  function grid(rows) {
    let first = Infinity, last = -Infinity;
    for (const r of rows) { if (r[0] < first) first = r[0]; if (r[0] > last) last = r[0]; }
    const t0 = Math.floor(first / DAY) * DAY, n = Math.round((last - t0) / BAR) + 1;
    const g = { t0, o: blank(n), h: blank(n), l: blank(n), c: blank(n), fund: new Float64Array(n) };
    for (const r of rows) {
      const i = Math.round((r[0] - t0) / BAR);
      g.o[i] = r[1]; g.h[i] = r[2]; g.l[i] = r[3]; g.c[i] = r[4];
    }
    return g;
  }

  // 펀딩비 [시각, 비율] → 그 시각이 든 15분봉에 더한다. 같은 시각이 두 번 오면 한 번만
  function addFunding(g, list) {
    const seen = new Set();
    for (const [t, r] of list) {
      if (seen.has(t)) continue;
      seen.add(t);
      const i = Math.round((Math.floor(t / BAR) * BAR - g.t0) / BAR);
      if (i >= 0 && i < g.fund.length) g.fund[i] += r;
    }
    return g;
  }

  // 15분 격자 → 하루 값. 시가는 첫 봉 시가, 고가·저가는 빈 봉을 빼고, 종가는 마지막으로 있던 봉의 종가
  function prep(g, key) {
    const n = g.o.length, nd = Math.ceil(n / PER);
    const complete = new Uint8Array(nd), od = blank(nd), hd = blank(nd), ld = blank(nd), cd = blank(nd);
    let lastC = NaN;
    for (let d = 0; d < nd; d++) {
      const s0 = d * PER, s1 = Math.min(n, s0 + PER);
      let cnt = 0, hi = NaN, lo = NaN;
      for (let i = s0; i < s1; i++) {
        const c = g.c[i], h = g.h[i], l = g.l[i];
        if (!isNaN(c)) { cnt++; lastC = c; }
        if (!isNaN(h) && !(hi >= h)) hi = h;
        if (!isNaN(l) && !(lo <= l)) lo = l;
      }
      complete[d] = cnt === PER ? 1 : 0;
      od[d] = g.o[s0]; hd[d] = hi; ld[d] = lo; cd[d] = lastC;
    }
    return { key, t0: g.t0, day0: g.t0 / DAY, nd, n, complete, od, hd, ld, cd, o: g.o, h: g.h, l: g.l, c: g.c, v: g.v || null, fund: g.fund };
  }

  // 현물(없어도 됨)과 선물을 잇는다. 큰 추세용 종가도 2019-10-01 전은 현물, 그 뒤는 선물로 채운다
  function market(spot, fut) {
    const cday0 = spot ? spot.day0 : fut.day0, last = fut.day0 + fut.nd - 1;
    const close = blank(last - cday0 + 1);
    for (let D = cday0; D <= last; D++) {
      const m = D < SWITCH ? spot : fut;
      if (!m) continue;
      const i = D - m.day0;
      if (i >= 0 && i < m.nd) close[D - cday0] = m.cd[i];
    }
    return { spot, fut, cday0, close, dayEnd: last + 1, cache: {} };
  }

  // 날마다 '그날 종가가 N일 평균(그날 포함)보다 위면 1, 아래면 -1, 평균을 못 내면 0'
  function trend(M, N) {
    const key = 'n' + N;
    if (M.cache[key]) return M.cache[key];
    const c = M.close, n = c.length, tr = new Int8Array(n);
    for (let i = N - 1; i < n; i++) {
      let s = 0;
      for (let j = i - N + 1; j <= i; j++) s += c[j];
      const sma = s / N;
      if (!isNaN(sma)) tr[i] = c[i] > sma ? 1 : -1;
    }
    return (M.cache[key] = tr);
  }

  function trendAt(M, tr, D) {
    const i = D - M.cday0;
    return tr && i >= 0 && i < tr.length ? tr[i] : 0;
  }

  // 한 번 거래의 결과. px 는 기준가(그 봉 시가가 이미 넘어 있었으면 시가), 미끄러짐 전 가격
  function settle(m, j, s1, side, px, P) {
    const entry = px * (1 + side * P.slip);
    const liqD = 1 / P.lev - MMR, liqPx = entry * (1 - side * liqD);
    const worse = (x, v) => side === 1 ? x <= v : x >= v;     // 손해 쪽으로 v 에 닿음
    const better = (x, v) => side === 1 ? x >= v : x <= v;    // 이익 쪽으로 v 에 닿음
    const end = P.hold > 0 && P.hold < 24 ? Math.min(s1, j + Math.round(P.hold * 4)) : s1;
    let exitBar = end, exitPx = m.o[end], why = end < s1 ? 'time' : 'day';
    if (!(P.sl > 0) && !(P.tp > 0)) {
      // 파이썬과 같은 길: 진입한 봉부터 나오기 전 봉까지 15분봉 최저·최고가로 강제청산만 본다
      let lo = NaN, hi = NaN;
      for (let b = j; b < end; b++) {
        const l = m.l[b], h = m.h[b];
        if (!isNaN(l) && !(lo <= l)) lo = l;
        if (!isNaN(h) && !(hi >= h)) hi = h;
      }
      if (side === 1 ? lo <= liqPx : hi >= liqPx) { why = 'liq'; exitPx = liqPx; }
    } else {
      const stopPx = P.sl > 0 ? entry * (1 - side * P.sl) : NaN;
      const takePx = P.tp > 0 ? entry * (1 + side * P.tp) : NaN;
      const guard = P.sl > 0 && P.sl < liqD;                  // 손절이 강제청산 가격보다 가까우면 손절이 먼저 걸린다
      for (let b = j; b < end; b++) {
        const adv = side === 1 ? m.l[b] : m.h[b], fav = side === 1 ? m.h[b] : m.l[b];
        if (guard) {
          // 들어간 봉은 진입 전후 순서를 모르니 종가로만 본다. 다만 강제청산 가격까지 내려간 봉이면 손절로 친다
          const hit = b === j ? worse(m.c[b], stopPx) || worse(adv, liqPx) : worse(adv, stopPx);
          if (hit) { exitBar = b; why = 'sl'; exitPx = b > j && worse(m.o[b], stopPx) ? m.o[b] : stopPx; break; }
        } else if (worse(adv, liqPx)) { exitBar = b; why = 'liq'; exitPx = liqPx; break; }
        if (P.tp > 0 && (b === j ? better(m.c[b], takePx) : better(fav, takePx))) {
          exitBar = b; why = 'tp'; exitPx = b > j && better(m.o[b], takePx) ? m.o[b] : takePx; break;
        }
      }
    }
    // 펀딩비: 들어간 봉 다음 봉부터 나온 봉까지 (시가에 나오면 그 시각 펀딩도 낸다 — 파이썬과 같은 셈)
    let fs = 0;
    if (P.funding) for (let b = j + 1; b <= exitBar; b++) fs += m.fund[b];
    const pnl = why === 'liq' ? -1 / P.lev - P.fee : side * (exitPx / entry - 1) - side * fs - 2 * P.fee;
    return { entry, exitBar, exitPx, why, fs, pnl };
  }

  // 하루 D 를 규칙 P 로 따져 본다. 자료 범위 밖이면 null
  function look(M, P, D, tr, alt) {
    const m = D < SWITCH ? M.spot : M.fut;
    if (!m) return null;
    const d = D - m.day0;
    if (d < 1 || d >= m.nd - 1) return null;
    const s0 = d * PER, s1 = s0 + PER;
    const x = { D, m, d, s0, s1, status: 'noData' };
    if (!(m.complete[d] && m.complete[d - 1]) || isNaN(m.o[s1])) return x;
    const r = m.hd[d - 1] - m.ld[d - 1];
    x.range = r / m.od[d - 1];
    x.up = m.od[d] + P.k * r;
    x.dn = m.od[d] - P.k * r;
    if (P.minRange > 0 && x.range < P.minRange) { x.status = 'filtered'; x.why = 'range'; return x; }
    let t = 0;
    if (P.N) {
      t = trendAt(M, tr || trend(M, P.N), D - 1);
      if (t === 0) { x.why = 'trend'; return x; }
    }
    x.trend = t;
    x.allowUp = (!P.N || t === 1) && P.dir !== 'short';
    x.allowDn = (!P.N || t === -1) && P.dir !== 'long';
    if (!x.allowUp && !x.allowDn) { x.status = 'filtered'; x.why = 'dir'; return x; }
    for (let b = s0; b < s1; b++) {
      const hu = x.allowUp && m.h[b] >= x.up, hd = x.allowDn && m.l[b] <= x.dn;
      if (!hu && !hd) continue;
      x.j = b;
      if (hu && hd) { x.status = 'both'; return x; }
      const side = hu ? 1 : -1;
      const px = side === 1 ? Math.max(x.up, m.o[b]) : Math.min(x.dn, m.o[b]);
      const a = settle(m, b, s1, side, px, P);
      x.status = 'trade';
      x.trade = { D, src: m.key, j: b, s0, s1, side, px, up: x.up, dn: x.dn, range: x.range,
                  entry: a.entry, entryT: m.t0 + b * BAR, exitBar: a.exitBar, exitT: m.t0 + a.exitBar * BAR,
                  exitPx: a.exitPx, why: a.why, fs: a.fs, pnl: a.pnl,
                  alt: alt ? settle(m, b, s1, -side, px, P).pnl : NaN };
      return x;
    }
    x.status = 'noTouch';
    return x;
  }

  // 기간 [P.from, P.to) 을 하루씩. opt.alt 면 같은 진입을 반대 방향으로 했을 때 손익도 적어 둔다 (무작위 비교용)
  function run(M, P, opt) {
    const alt = !!(opt && opt.alt), tr = P.N ? trend(M, P.N) : null;
    const from = Math.max(P.from, M.cday0), to = Math.min(P.to, M.dayEnd);
    const trades = [], cnt = { days: 0, trade: 0, noTouch: 0, both: 0, noData: 0, filtered: 0 };
    let first = null, last = null;
    for (let D = from; D < to; D++) {
      const x = look(M, P, D, tr, alt);
      if (!x) continue;
      if (first === null) first = D;
      last = D;
      cnt.days++;
      cnt[x.status]++;
      if (x.trade) trades.push(x.trade);
    }
    return { trades, cnt, first, last };
  }

  // 거래 목록 → 성적. 자산은 거래마다 (1 + 레버리지 × 증거금 비중 × 손익) 배
  function summarize(trades, P) {
    const n = trades.length;
    if (!n) return null;
    const k = P.lev * P.ratio, why = {};
    let sum = 0, wins = 0, wsum = 0, lsum = 0;
    for (const t of trades) {
      sum += t.pnl;
      if (t.pnl > 0) { wins++; wsum += t.pnl; } else lsum += t.pnl;
      why[t.why] = (why[t.why] || 0) + 1;
    }
    const mean = sum / n;
    let ss = 0;
    for (const t of trades) ss += (t.pnl - mean) * (t.pnl - mean);
    const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : NaN;
    const eq = new Float64Array(n), dd = new Float64Array(n), years = new Map(), months = new Map();
    let e = 1, peak = 1, mdd = 0, ruined = false;
    for (let i = 0; i < n; i++) {
      const t = trades[i], before = e;
      e = e * (1 + k * t.pnl);
      if (!(e > 0)) { e = 0; ruined = true; }
      eq[i] = e;
      if (e > peak) peak = e;
      dd[i] = e / peak - 1;
      if (dd[i] < mdd) mdd = dd[i];
      const dt = new Date(t.D * DAY), y = dt.getUTCFullYear(), mo = dt.getUTCMonth() + 1;
      let Y = years.get(y);
      if (!Y) years.set(y, Y = { y, n: 0, wins: 0, sum: 0, liq: 0, e0: before, e1: before, peak: before, mdd: 0 });
      Y.n++; Y.sum += t.pnl; Y.e1 = e;
      if (t.pnl > 0) Y.wins++;
      if (t.why === 'liq') Y.liq++;
      if (e > Y.peak) Y.peak = e; else if (Y.peak > 0) Y.mdd = Math.min(Y.mdd, e / Y.peak - 1);
      const mk = y * 100 + mo;
      let Mo = months.get(mk);
      if (!Mo) months.set(mk, Mo = { y, m: mo, n: 0, e0: before, e1: before });
      Mo.n++; Mo.e1 = e;
    }
    return { n, wins, win: wins / n, mean, sd, t: n > 1 ? mean / (sd / Math.sqrt(n)) : NaN,
             avgWin: wins ? wsum / wins : NaN, avgLoss: n > wins ? lsum / (n - wins) : NaN,
             why, mult: e, mdd, ruined, eq, dd, years: [...years.values()], months };
  }

  // 같은 날 같은 시각·같은 가격에 방향만 무작위로 reps 번 → 실제 거래당 손익이 그보다 나은 비율
  function randomBeat(trades, reps, seed) {
    const n = trades.length;
    if (n < 2) return NaN;
    let s = seed >>> 0;
    const rnd = () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let mean = 0;
    for (const t of trades) mean += t.pnl;
    mean /= n;
    let below = 0;
    for (let r = 0; r < reps; r++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += rnd() < 0.5 ? trades[i].pnl : trades[i].alt;
      if (sum / n < mean) below++;
    }
    return below / reps;
  }

  // 기준가 폭 k 와 큰 추세 N 만 바꿔 가며 (나머지는 P 그대로)
  function sweep(M, P, ks, Ns) {
    const out = [];
    for (const k of ks) for (const N of Ns) {
      const Q = Object.assign({}, P, { k, N });
      const S = summarize(run(M, Q).trades, Q);
      out.push({ k, N, n: S ? S.n : 0, mean: S ? S.mean : NaN, mult: S ? S.mult : NaN, mdd: S ? S.mdd : NaN });
    }
    return out;
  }

  // ---- 그날까지의 자료로만 값을 고르기 ----
  // 후보 (k, N) 하나를 from 부터 끝까지 한 번 돌려 둔다. 하루하루가 서로 독립이라 날짜로 잘라 써도 같은 거래다.
  // ps · pq 는 손익과 손익 제곱의 누적 합 (기간을 잘라 평균 · t값을 바로 내려고)
  function candidate(M, P, k, N, from) {
    const trades = run(M, Object.assign({}, P, { k, N, from, to: Infinity })).trades, n = trades.length;
    const D = new Int32Array(n), ps = new Float64Array(n + 1), pq = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const p = trades[i].pnl;
      D[i] = trades[i].D; ps[i + 1] = ps[i] + p; pq[i + 1] = pq[i] + p * p;
    }
    return { k, N, trades, D, ps, pq };
  }

  // 후보 c 가 [a, b) 날에 한 거래의 성적. i · j 는 거래 목록에서의 자리
  function span(c, a, b) {
    const lower = x => { let lo = 0, hi = c.D.length; while (lo < hi) { const m = (lo + hi) >> 1; if (c.D[m] < x) lo = m + 1; else hi = m; } return lo; };
    const i = lower(a), j = lower(b), n = j - i;
    if (!n) return { n: 0, sum: 0, mean: NaN, t: NaN, i, j };
    const sum = c.ps[j] - c.ps[i], mean = sum / n;
    const sd = n > 1 ? Math.sqrt(Math.max(0, c.pq[j] - c.pq[i] - n * mean * mean) / (n - 1)) : NaN;
    return { n, sum, mean, t: sd > 0 ? mean / (sd / Math.sqrt(n)) : NaN, i, j };
  }

  // 적용 기간을 months 달씩 끊는다 (달 첫날에서). 학습은 적용 첫날 전날까지: win 일 동안 (0 이면 start 부터 전부)
  function steps(start, first, end, months, win) {
    const out = [], d = new Date(first * DAY), y = d.getUTCFullYear();
    let m = d.getUTCMonth();
    for (let s = first; s < end;) {
      m += months;
      const e = Math.min(end, Date.UTC(y, m, 1) / DAY);
      out.push({ a: win ? Math.max(start, s - win) : start, b: s, s, e });
      s = e;
    }
    return out;
  }

  // 구간마다: 학습 [a, b) 에서 점수(opt.metric: t · mean · sum)가 가장 높은 후보를 골라 적용 [s, e) 에 쓴다.
  // 학습 거래가 opt.minN 건이 안 되는 후보는 빼고, opt.rest 면 가장 좋은 점수도 0 이하일 때 그 구간은 쉰다
  function walk(cands, stepList, opt) {
    const metric = opt.metric || 't', minN = Math.max(2, opt.minN || 0), trades = [], out = [];
    for (const st of stepList) {
      let pick = -1, best = -Infinity;
      const grid = cands.map((c, i) => {
        const train = span(c, st.a, st.b), test = span(c, st.s, st.e);
        const score = train.n >= minN ? train[metric] : NaN;
        if (score > best) { best = score; pick = i; }
        return { k: c.k, N: c.N, train, test, score };
      });
      if (opt.rest && !(best > 0)) pick = -1;
      if (pick >= 0) { const c = cands[pick], g = grid[pick].test; for (let i = g.i; i < g.j; i++) trades.push(c.trades[i]); }
      out.push(Object.assign({}, st, { grid, pick, score: best }));
    }
    return { steps: out, trades };
  }

  // 아직 끝나지 않은 오늘 (선물 마지막 날): 기준가와 지금 상태
  function today(M, P) {
    const m = M.fut, d = m.nd - 1, D = m.day0 + d, s0 = d * PER;
    if (d < 1 || !m.complete[d - 1] || isNaN(m.od[d])) return null;
    let lastBar = m.n - 1;
    while (lastBar >= s0 && isNaN(m.c[lastBar])) lastBar--;
    const r = m.hd[d - 1] - m.ld[d - 1];
    const x = { D, open: m.od[d], range: r / m.od[d - 1], up: m.od[d] + P.k * r, dn: m.od[d] - P.k * r,
                last: lastBar >= s0 ? m.c[lastBar] : m.od[d], lastT: m.t0 + (lastBar + 1) * BAR, status: 'waiting' };
    if (P.minRange > 0 && x.range < P.minRange) { x.status = 'filtered'; x.why = 'range'; return x; }
    let t = 0;
    if (P.N) { t = trendAt(M, trend(M, P.N), D - 1); if (t === 0) { x.status = 'noData'; return x; } }
    x.trend = t;
    x.allowUp = (!P.N || t === 1) && P.dir !== 'short';
    x.allowDn = (!P.N || t === -1) && P.dir !== 'long';
    if (!x.allowUp && !x.allowDn) { x.status = 'filtered'; x.why = 'dir'; return x; }
    for (let b = s0; b <= lastBar; b++) {
      const hu = x.allowUp && m.h[b] >= x.up, hd = x.allowDn && m.l[b] <= x.dn;
      if (!hu && !hd) continue;
      if (hu && hd) { x.status = 'both'; return x; }
      const side = hu ? 1 : -1, px = side === 1 ? Math.max(x.up, m.o[b]) : Math.min(x.dn, m.o[b]);
      const entry = px * (1 + side * P.slip);
      let fs = 0;
      if (P.funding) for (let i = b + 1; i <= lastBar; i++) fs += m.fund[i];
      Object.assign(x, { status: 'open', side, entry, entryT: m.t0 + b * BAR,
                         pnl: side * (x.last / entry - 1) - side * fs - 2 * P.fee });
      return x;
    }
    return x;
  }

  // 하루봉 (차트용): 그날 쓰는 가격(현물/선물)의 시가·고가·저가·종가
  function daily(M, D) {
    const m = D < SWITCH ? M.spot : M.fut;
    if (!m) return null;
    const d = D - m.day0;
    if (d < 0 || d >= m.nd || isNaN(m.od[d]) || isNaN(m.hd[d])) return null;
    return [m.od[d], m.cd[d], m.ld[d], m.hd[d]];
  }

  return { DAY, BAR, PER, MMR, SWITCH, dayOf, grid, addFunding, prep, market, trend, settle, look, run,
           summarize, randomBeat, sweep, candidate, span, steps, walk, today, daily };
}));
