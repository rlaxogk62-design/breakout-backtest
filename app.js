/* 단타 백테스트 화면 — 입력과 표시만 맡는다. 계산은 engine.js(BTE), 시세 받기는 data.js(BTData). */
(() => {
  'use strict';
  const E = window.BTE, L = window.BTData;
  const DAY = E.DAY, BAR = E.BAR, KST = 9 * 3600000;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const nf = (x, d = 0) => Number.isFinite(x) ? x.toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d }) : '-';
  const pc = (x, d = 2, sign = true) => Number.isFinite(x) ? (sign && x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%' : '-';
  const p2 = n => String(n).padStart(2, '0');
  const ds = D => new Date(D * DAY).toISOString().slice(0, 10);          // 날 번호 → 그날 (한국 오전 9시에 시작)
  const kt = (ms, date = true) => { const x = new Date(ms + KST); return (date ? p2(x.getUTCMonth() + 1) + '-' + p2(x.getUTCDate()) + ' ' : '') + p2(x.getUTCHours()) + ':' + p2(x.getUTCMinutes()); };
  const ymd = ms => { const x = new Date(ms + KST); return x.getUTCFullYear() + '-' + p2(x.getUTCMonth() + 1) + '-' + p2(x.getUTCDate()); };
  const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const PX = p => nf(p, p < 1000 ? 2 : 1);
  const SIDE = { 1: '롱', '-1': '숏' };
  const WHY = { day: '다음 날 9시', time: '보유 시간 끝', sl: '손절', tp: '익절', liq: '강제청산' };
  const DOWN = 'path://M0,0L10,0L5,10Z';

  // ---- 설정: 처음 값 = 가상 매매로 기록 중인 규칙 ----
  const RULE = { k: 0.5, N: 50, dir: 'both', minRange: 0, hold: 24, sl: 0, tp: 0, lev: 5, ratio: 25, fee: 0.045, slip: 0.02, funding: true };
  const DEF = Object.assign({ period: 'all', from: '2018-04-01', to: '', capital: 1000, metric: 'mean', log: true }, RULE);
  const PERIODS = { all: ['2018-04-01', ''], recent: ['2022-01-01', ''], early: ['2019-10-01', '2021-12-31'],
                    spot: ['2018-04-01', '2019-09-30'], paper: ['2026-12-12', ''] };
  const KEY = 'breakout-backtest-settings-v1';
  const PAPER = E.dayOf(PERIODS.paper[0]);   // 가상 매매 기록 첫날
  let V = Object.assign({}, DEF);
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s) for (const k in DEF) if (k in s && typeof s[k] === typeof DEF[k]) V[k] = s[k];
  } catch (e) { /* 저장소를 못 쓰면 처음 값 */ }
  const store = () => { try { localStorage.setItem(KEY, JSON.stringify(V)); } catch (e) { /* 무시 */ } };

  const SL = {
    k: x => '× ' + x.toFixed(2),
    minRange: x => x ? x.toFixed(1) + '% 이상' : '조건 없음',
    hold: x => x >= 24 ? '다음 날 9시까지' : x + '시간',
    sl: x => x ? x.toFixed(2) + '%' : '없음',
    tp: x => x ? x.toFixed(1) + '%' : '없음',
    lev: x => x + '배',
    ratio: x => x + '%',
    fee: x => x.toFixed(3) + '%',
    slip: x => x.toFixed(2) + '%',
  };

  function params(v = V) {
    let from, to = Infinity;
    if (v.period === 'custom') { from = E.dayOf(v.from); if (v.to) to = E.dayOf(v.to) + 1; }
    else if (v.period === 'y1') from = (M ? M.dayEnd - 1 : Math.floor(Date.now() / DAY)) - 365;
    else { const p = PERIODS[v.period] || PERIODS.all; from = E.dayOf(p[0]); if (p[1]) to = E.dayOf(p[1]) + 1; }
    if (!Number.isFinite(from)) from = E.dayOf('2018-04-01');
    if (Number.isNaN(to)) to = Infinity;
    return { from, to, k: v.k, N: v.N, dir: v.dir, minRange: v.minRange / 100, hold: v.hold >= 24 ? 0 : v.hold,
             sl: v.sl / 100, tp: v.tp / 100, lev: v.lev, ratio: v.ratio / 100, fee: v.fee / 100, slip: v.slip / 100, funding: v.funding };
  }

  function syncUI() {
    for (const id in SL) { $(id).value = V[id]; $('o-' + id).textContent = SL[id](+V[id]); }
    document.querySelectorAll('.seg').forEach(g => g.querySelectorAll('button').forEach(b => {
      const on = String(V[g.dataset.id]) === b.dataset.v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
    }));
    $('funding').checked = V.funding;
    $('logscale').checked = V.log;
    $('capital').value = V.capital;
    $('from').value = V.from;
    $('to').value = V.to;
    $('dates').hidden = V.period !== 'custom';
  }

  // ---- 상태 ----
  let M = null, P = null, R = null, S = null, rb = NaN, rbStale = false, sel = null, page = 0, busy = false, timer = 0, raf = 0;
  let cur = null;        // 지금 결과 (그래프용 점과 요약)
  let last = null;       // 마지막으로 다 그린 결과 — 다음에 값을 바꾸기 시작하면 이것이 '바꾸기 전'이 된다
  let base = null;       // 견줄 결과: 바꾸기 전, 또는 고정한 기준
  let pin = false, lastChange = 0, dataEnd = 0, paper = null;
  const zoomKey = {};
  const charts = {};
  const chart = id => typeof echarts === 'undefined' ? null : (charts[id] || (charts[id] = echarts.init($(id))));
  const AX = () => ({ axisLine: { lineStyle: { color: css('--line-2') } }, axisTick: { show: false },
                      axisLabel: { color: css('--muted'), fontSize: 11 }, splitLine: { lineStyle: { color: css('--line') } } });
  const TIP = () => ({ backgroundColor: '#fff', borderColor: css('--line-2'), borderWidth: 1, padding: [8, 10],
                       textStyle: { color: css('--ink'), fontSize: 12 }, extraCssText: 'box-shadow:0 4px 14px rgba(0,0,0,.08);border-radius:6px' });
  const TIME = { year: '{yyyy}', month: '{M}월', day: '{M}/{d}', hour: '{HH}:{mm}', minute: '{HH}:{mm}' };
  const GHOST = '#8E8F88';
  // 보던 기간(확대 범위)을 기억했다가, 같은 기간이면 다시 그릴 때 그대로 둔다
  const keepZoom = (id, c, key, dflt) => {
    let z = dflt;
    if (zoomKey[id] === key) { const o = c.getOption(), d = o && o.dataZoom && o.dataZoom[0]; if (d && Number.isFinite(d.start)) z = [d.start, d.end]; }
    zoomKey[id] = key;
    return z;
  };

  // ---- 바꾸기 전과 견주기 ----
  const NAME = { k: '기준가 폭 k', N: '큰 추세', dir: '방향', minRange: '변동폭 하한', hold: '최대 보유', sl: '손절', tp: '익절', lev: '레버리지',
                 ratio: '증거금', fee: '수수료', slip: '미끄러짐', funding: '펀딩비', capital: '시작 자금' };
  const DIR = { both: '롱·숏', long: '롱만', short: '숏만' };
  const periodText = v => v.period === 'custom' ? v.from + ' ~ ' + (v.to || '오늘') : (document.querySelector('.seg[data-id=period] button[data-v="' + v.period + '"]') || {}).textContent || v.period;
  const valText = (k, x) => k in SL ? SL[k](+x) : k === 'N' ? (x ? x + '일' : '없음') : k === 'dir' ? DIR[x] : k === 'funding' ? (x ? '반영' : '안 함') : nf(x);
  function diff(a, b) {
    const out = [];
    if (periodText(a) !== periodText(b)) out.push('기간 ' + periodText(a) + ' → ' + periodText(b));
    for (const k in NAME) if (a[k] !== b[k]) out.push(NAME[k] + ' ' + valText(k, a[k]) + ' → ' + valText(k, b[k]));
    return out;
  }
  const cmpBase = () => base && !base.none && diff(base.V, V).length ? base : null;

  function compute() {
    P = params();
    R = E.run(M, P, { alt: true });
    S = E.summarize(R.trades, P);
    const v = { V: Object.assign({}, V), none: !S };
    if (S) {
      const cap = V.capital, x0 = R.first * DAY, x1 = (R.last + 1) * DAY;
      v.eq = [[x0, cap]]; v.dd = [[x0, 0]];
      R.trades.forEach((t, i) => { v.eq.push([t.exitT, cap * S.eq[i]]); v.dd.push([t.exitT, S.dd[i] * 100]); });
      v.eq.push([x1, cap * S.mult]); v.dd.push([x1, S.dd[S.n - 1] * 100]);
      v.x1 = x1; v.final = cap * S.mult; v.n = S.n; v.mean = S.mean; v.mdd = S.mdd; v.liq = S.why.liq || 0; v.rb = NaN;
      v.years = new Map(S.years.map(Y => [Y.y, Y.e0 > 0 ? Y.e1 / Y.e0 - 1 : NaN]));
    }
    cur = v;
  }

  // 값을 바꾸면: 숫자와 자산 그래프는 바로, 나머지 그래프·표는 손을 멈춘 뒤에
  function changed() {
    const now = Date.now();
    if (!pin && last && now - lastChange > 1500) base = last;   // 바꾸기 시작하기 직전 결과를 남겨 둔다
    lastChange = now;
    store();
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; quick(); });
    clearTimeout(timer);
    timer = setTimeout(render, 280);
  }

  function quick() {
    if (!M) return;
    compute();
    rbStale = true;
    heroResult(); kpis(); drawEquity();
  }

  function render() {
    if (!M) return;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }   // 늦게 온 빠른 그리기가 다 그린 화면을 덮지 않게
    clearTimeout(timer);
    compute();
    rb = S && S.n > 1 ? E.randomBeat(R.trades, 2000, 20261211) : NaN;
    rbStale = false;
    cur.rb = rb;
    page = 0;
    if (sel === null || R.first === null || sel < R.first || sel > R.last) sel = R.trades.length ? R.trades[R.trades.length - 1].D : R.last;
    heroResult(); basisCard(); kpis(); drawEquity(); infoNote(); todayCard(); drawPrice(); drawDay(); drawYears(); yearsTable(); monthsTable(); tradesTable();
    last = cur;
    setTimeout(sweepGrid, 0);
  }

  function heroResult() {
    const cap = V.capital;
    $('hero-result').innerHTML = S
      ? `지금 설정이면 ${ds(R.first)}부터 <b>${nf(cap)} → ${nf(cap * S.mult)} USDT</b>, 가장 크게 빠졌을 때 <b>${pc(S.mdd, 0)}</b>입니다.`
      : '고른 기간에는 끝난 거래가 없습니다.';
  }

  // 어떤 자료로, 어떻게 정한 규칙이, 지금 어떻게 적용되고 있는지
  function basisCard() {
    const T0 = E.dayOf('2018-04-01'), span = PAPER - T0, pos = D => Math.max(0, Math.min(1, (D - T0) / span)) * 100;
    let selA = '', selB = '', selText = '고른 기간에 계산할 날이 없습니다';
    if (R.first !== null) {
      const a = pos(R.first), b = pos(R.last + 1);
      if (b > a) selA = `<i style="left:${a.toFixed(2)}%;width:${Math.max(.6, b - a).toFixed(2)}%"></i>`;
      if (R.last >= PAPER) selB = '<i style="left:0;width:100%"></i>';
      selText = `지금 계산 중인 기간 <b>${ds(R.first)} ~ ${ds(R.last)}</b>`;
    }
    let yrs = '';
    for (let y = 2019; y <= 2026; y++) yrs += `<span style="left:${pos(E.dayOf(y + '-01-01')).toFixed(2)}%">${y}</span>`;
    // 두 칸(이미 본 자료 | 처음 보는 자료)을 줄 단위로 맞춘다: 설명, 막대, 계산 중인 기간, 연도
    $('tl').innerHTML =
      `<div class="cap"><span class="w">규칙을 고를 때 </span><b>이미 본 자료</b> · <span class="nb">2018-04-01 ~ 2026-12-10</span></div>
      <div class="cap"><span class="w">규칙을 정한 뒤 · </span><b>처음 보는 자료</b></div>
      <div class="bar"><i class="spot" style="flex:${E.SWITCH - T0}">현물<span class="w">&nbsp;자료</span></i><i class="fut" style="flex:${PAPER - E.SWITCH}">선물<span class="w">&nbsp;자료 · 펀딩비 반영</span></i></div>
      <div class="bar"><i class="paper">가상 매매 기록</i></div>
      <div class="sel">${selA}</div><div class="sel">${selB}</div>
      <div class="yrs">${yrs}</div><div class="yrs"><span class="l">${ds(PAPER)} ~</span></div>
      <div class="key"><i></i>${selText}</div>`;

    $('b-data').innerHTML = `바이낸스 BTCUSDT <b>15분봉</b>. 2019-09까지는 현물, 그 뒤는 선물(무기한)과 실제 펀딩비입니다. 받은 시세는 <b>${kt(dataEnd)}</b>까지.` +
      (M.spot ? '' : ' 현물 자료는 받지 못했습니다.');

    const off = Object.keys(RULE).filter(k => V[k] !== RULE[k]).map(k => NAME[k] + ' ' + valText(k, RULE[k]) + ' → ' + valText(k, V[k]));
    const pill = $('b-same');
    pill.className = 'pill ' + (off.length ? 'warn' : 'good');
    pill.textContent = off.length ? '화면 설정이 기록 중인 규칙과 다름' : '화면 설정 = 기록 중인 규칙';
    let rec;
    if (!paper || paper.r.first === null) rec = '아직 계산할 날이 없습니다.';
    else rec = `<b>${nf(paper.r.cnt.days)}일째</b> · 끝난 거래 <b>${nf(paper.s ? paper.s.n : 0)}건</b>` + (paper.s ? ` · 자산 <b class="${paper.s.mult >= 1 ? 'up' : 'down'}">${pc(paper.s.mult - 1, 1)}</b>` : '') + '.';
    $('b-now').innerHTML = `2026-12-11에 규칙을 고정했고 <b>${ds(PAPER).slice(5)} 오전 9시부터 가상 매매로 기록</b>합니다(실제 주문 없음). ${rec}` +
      (off.length ? `<br><span class="off">화면은 지금 다른 값으로 계산 중: ${off.map(esc).join(' · ')}</span>` : '');
  }

  function infoNote() {
    const c = R.cnt;
    if (R.first === null) {
      $('info').innerHTML = V.period === 'paper' && Date.now() < (PAPER + 1) * DAY
        ? `가상 매매 기록은 ${ds(PAPER)} 오전 9시에 시작해 아직 계산할 날이 없습니다.`
        : '고른 기간에 시세 자료가 없습니다. 기간을 다시 골라 주세요.';
      return;
    }
    const price = R.last < E.SWITCH ? '현물 (펀딩 없음)' : R.first < E.SWITCH ? '2019-09-30까지 현물(펀딩 없음), 그 뒤 선물' : '선물 BTCUSDT 무기한';
    $('info').innerHTML = `<b>기간</b> ${ds(R.first)} ~ ${ds(R.last)} · ${nf(c.days)}일 (하루는 한국 오전 9시부터) · <b>가격</b> ${price}<br>
      거래한 날 ${nf(c.trade)} · 기준가에 안 닿은 날 ${nf(c.noTouch)} · 같은 15분에 양쪽 다 닿아 쉰 날 ${nf(c.both)}` +
      (c.filtered ? ` · 조건으로 쉰 날 ${nf(c.filtered)}` : '') + (c.noData ? ` · 자료가 모자라 쉰 날 ${nf(c.noData)}` : '') +
      '<br>거래가 끝날 때마다 자산이 바뀝니다. 비율 눈금에서는 같은 높이가 같은 비율의 변화입니다. 그래프를 끌면 옆으로 움직이고 Ctrl+휠로 확대합니다.';
  }

  function sidesText(x) {
    const s = x.allowUp && x.allowDn ? '롱·숏 둘 다' : x.allowUp ? '롱만' : '숏만';
    return x.trend ? `어제 종가가 ${V.N}일 평균 ${x.trend === 1 ? '위' : '아래'} → ${s}` : s;
  }

  function todayCard() {
    const x = E.today(M, P), el = $('today');
    if (!x || x.D !== Math.floor(Date.now() / DAY)) { el.hidden = true; return; }   // 시세가 오늘까지 없으면 숨김
    el.hidden = false;
    let state;
    if (x.status === 'open') state = `<b>${kt(x.entryT)} ${SIDE[x.side]} 진입 ${PX(x.entry)}</b> · 지금 ${PX(x.last)} · 지금 나오면 순손익 <b>${pc(x.pnl)}</b>`;
    else if (x.status === 'both') state = '같은 15분에 양쪽 기준가에 다 닿아 오늘은 쉽니다.';
    else if (x.status === 'filtered') state = x.why === 'range' ? `어제 변동폭 ${pc(x.range, 1, false)}가 하한보다 작아 오늘은 쉽니다.` : '방향 조건이 큰 추세와 맞지 않아 오늘은 쉽니다.';
    else if (x.status === 'noData') state = '큰 추세 평균을 낼 자료가 모자랍니다.';
    else state = `아직 기준가에 안 닿았습니다 · 지금 ${PX(x.last)}`;
    el.innerHTML = `<div class="cardhead"><span class="kicker">오늘</span>${ds(x.D)} 오전 9시 ~ 다음 날 오전 9시<span class="sub">${kt(x.lastT)} 기준 · 지금 설정으로</span></div>
      <p>시가 ${PX(x.open)} · 어제 변동폭 ${pc(x.range, 1, false)} → 롱 기준가 <b>${PX(x.up)}</b> · 숏 기준가 <b>${PX(x.dn)}</b>` +
      (x.allowUp !== undefined ? ` · ${sidesText(x)}` : '') + `</p><p>${state}</p>`;
  }

  const kpi = o => `<div class="kpi ${o.cls || ''}"${o.title ? ' title="' + esc(o.title) + '"' : ''}><div class="k">${o.k}</div>` +
    `<div class="v${(o.v + (o.unit || '')).length > 9 ? ' long' : ''}">${o.v}${o.unit ? '<small>' + o.unit + '</small>' : ''}</div><div class="s">${o.s || ''}</div>${o.d || ''}</div>`;
  function kpis() {
    if (!S) {
      const paper = V.period === 'paper';
      $('kpis').innerHTML = kpi({ k: '거래', v: '0', unit: '건', cls: 'wide', s: paper && Date.now() < PAPER * DAY
        ? `가상 매매 기록은 ${ds(PAPER)} 오전 9시에 시작합니다. 첫 결과는 ${ds(PAPER + 1)} 오전 9시 뒤에 나옵니다.`
        : paper ? '가상 매매 기록 기간에 아직 끝난 거래가 없습니다. 거래는 들어간 다음 날 오전 9시에 끝납니다.'
        : '이 기간·설정으로는 끝난 거래가 없습니다.' });
      return;
    }
    const cap = V.capital, b = cmpBase(), W = pin ? '기준' : '전';
    // 바꾸기 전과의 차이: 좋아졌으면 초록, 나빠졌으면 빨강 (better: 1 = 클수록 좋음, -1 = 작을수록 좋음, 0 = 좋고 나쁨 없음)
    const dl = (now, was, show, gap, better) => {
      if (!b || !Number.isFinite(now) || !Number.isFinite(was)) return '<div class="d"></div>';
      if (show(now) === show(was)) return `<div class="d same">${W}과 같음</div>`;
      const up = now > was, cls = !better ? 'same' : up === (better > 0) ? 'good' : 'bad';
      return `<div class="d ${cls}" title="${W} ${show(was)}">${up ? '▲' : '▼'} ${gap(Math.abs(now - was))}<span>${W} ${show(was)}</span></div>`;
    };
    const cnt = x => nf(x) + '건', times = x => nf(x) + '회', pts = d => x => (x * 100).toFixed(d) + '%p', rnd = x => Math.round(x * 100) + '%';
    const others = Object.keys(S.why).filter(k => k !== 'day' && k !== 'liq').map(k => WHY[k] + ' ' + nf(S.why[k])).join(' · ');
    const whyAll = Object.keys(S.why).map(k => WHY[k] + ' ' + nf(S.why[k])).join(' · ');
    $('kpis').innerHTML = [
      kpi({ k: '최종 자산', v: nf(cap * S.mult), unit: 'USDT', cls: 'main' + (S.mult < 1 ? ' lose' : ''),
            s: `시작 ${nf(cap)} · ×${S.mult.toFixed(2)}` + (S.ruined ? ' · 자산 0' : ''), d: dl(cur.final, b && b.final, x => nf(x), x => nf(x), 1),
            title: `시작 ${nf(cap)} USDT가 ${S.mult.toFixed(2)}배` + (S.ruined ? ' · 중간에 자산이 0이 됨' : '') }),
      kpi({ k: '거래', v: nf(S.n), unit: '건', s: `이긴 거래 ${pc(S.win, 0, false)}`, d: dl(cur.n, b && b.n, cnt, cnt, 0),
            title: `이긴 거래 ${pc(S.win, 0, false)} · 이길 때 평균 ${pc(S.avgWin)} · 질 때 평균 ${pc(S.avgLoss)}` }),
      kpi({ k: '거래당 순수익', v: pc(S.mean, 3), cls: S.mean > 0 ? 'good' : 'bad', s: 't ' + (Number.isFinite(S.t) ? S.t.toFixed(2) : '-') + ' (2 넘으면 운 아님)',
            d: dl(cur.mean, b && b.mean, x => pc(x, 3), pts(3), 1), title: '수수료·펀딩비를 뺀 값의 평균, 레버리지 전. t값이 2를 넘으면 운으로 보기 어렵습니다' }),
      kpi({ k: '최대 낙폭', v: pc(S.mdd, 1), s: '고점에서 가장 크게 빠진 폭', d: dl(cur.mdd, b && b.mdd, x => pc(x, 1), pts(1), 1),
            title: '가장 높았던 자산에서 가장 크게 빠진 비율' }),
      kpi({ k: '무작위 방향 대비', v: Number.isFinite(rb) ? rnd(rb) : '-', cls: rbStale ? 'stale' : '', s: '무작위 2,000번보다 나은 비율',
            d: rbStale ? '<div class="d"></div>' : dl(cur.rb, b && b.rb, rnd, pts(0), 1), title: '같은 날·같은 시각에 방향만 무작위로 2,000번 해 본 것보다 거래당 순수익이 나았던 비율' }),
      kpi({ k: '강제청산', v: nf(S.why.liq || 0), unit: '회', cls: S.why.liq ? 'bad' : '', s: others || '모두 다음 날 9시에 나옴',
            d: dl(cur.liq, b && b.liq, times, times, -1), title: '나온 까닭: ' + whyAll }),
    ].join('');
  }

  function drawEquity() {
    const c = chart('eq'), b = cmpBase();
    $('pin').textContent = pin ? '고정 풀기' : '지금을 기준으로 고정';
    $('pin').classList.toggle('on', pin);
    $('cmp').innerHTML = b
      ? `<i class="sw"></i>지금 <i class="sw was"></i>${pin ? '고정한 기준' : '바꾸기 전'} · <b>${diff(b.V, V).map(esc).join(' · ')}</b>`
      : pin ? '지금 결과를 기준으로 고정했습니다. 값을 바꾸면 기준이 점선으로 남습니다.' : '값을 바꾸면 바꾸기 전 결과가 점선으로 남아 차이가 보입니다.';
    if (!c) return;
    if (!S) { c.clear(); return; }
    const x0 = R.first * DAY, x1 = cur.x1, wide = innerWidth >= 600;
    const log = V.log && !S.ruined && !(b && b.eq.some(p => !(p[1] > 0))), lab = { color: css('--muted'), fontSize: 11 };
    const z = keepZoom('eq', c, R.first + ':' + R.last, [0, 100]);
    // 비율 눈금은 자료의 위아래에 조금만 여유를 둬서 그래프가 칸을 꽉 채우게
    let lo = Infinity, hi = 0;
    for (const p of cur.eq) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
    if (b) for (const p of b.eq) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
    const W = pin ? '기준' : '전';
    const tag = (name, pt, text, color, bold) => ({ name, type: 'scatter', data: [pt], symbolSize: 6, silent: true, z: 6, itemStyle: { color },
      label: { show: wide, position: 'right', distance: 6, formatter: text, color, fontSize: 11, fontWeight: bold ? 700 : 400 }, labelLayout: { moveOverlap: 'shiftY' } });
    const series = [
      { name: '지금', type: 'line', step: 'end', data: cur.eq, showSymbol: false, z: 4, lineStyle: { color: css('--ink'), width: 1.8 }, areaStyle: log ? null : { color: 'rgba(34,35,32,.06)' } },
      { name: '지금 낙폭', type: 'line', step: 'end', xAxisIndex: 1, yAxisIndex: 1, data: cur.dd, showSymbol: false, z: 4, lineStyle: { color: css('--bad'), width: 1 }, areaStyle: { color: 'rgba(192,57,43,.14)' } },
      tag('지금 끝', [x1, cur.final], '지금 ' + nf(cur.final), css('--ink'), true),
    ];
    if (b) {
      series.push({ name: W, type: 'line', step: 'end', data: b.eq, showSymbol: false, z: 3, lineStyle: { color: GHOST, width: 1.4, type: [5, 4] } });
      series.push({ name: W + ' 낙폭', type: 'line', step: 'end', xAxisIndex: 1, yAxisIndex: 1, data: b.dd, showSymbol: false, z: 3, lineStyle: { color: GHOST, width: 1, type: [5, 4] } });
      if (b.x1 >= x0 && b.x1 <= x1) series.push(tag(W + ' 끝', [b.x1, b.final], W + ' ' + nf(b.final), css('--muted'), false));
    }
    c.setOption({
      animation: false,
      grid: [{ left: 66, right: wide ? 98 : 16, top: 12, bottom: '33%' }, { left: 66, right: wide ? 98 : 16, top: '72%', bottom: 26 }],
      tooltip: Object.assign(TIP(), { trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: css('--line-2') } },
        formatter: ps => {
          const g = n => ps.find(p => p.seriesName === n), e = g('지금'), d = g('지금 낙폭'), e0 = g(W), d0 = g(W + ' 낙폭');
          if (!e && !e0) return '';
          return ymd((e || e0).value[0]) + (e ? '<br>지금 자산 ' + nf(e.value[1]) + ' USDT' + (d ? ' · 고점 대비 ' + d.value[1].toFixed(1) + '%' : '') : '') +
            (e0 ? '<br>' + W + ' 자산 ' + nf(e0.value[1]) + ' USDT' + (d0 ? ' · 고점 대비 ' + d0.value[1].toFixed(1) + '%' : '') : '');
        } }),
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      dataZoom: [{ type: 'inside', xAxisIndex: [0, 1], start: z[0], end: z[1], zoomOnMouseWheel: 'ctrl', filterMode: 'none' }],
      xAxis: [Object.assign(AX(), { type: 'time', gridIndex: 0, min: x0, max: x1, axisLabel: { show: false }, splitLine: { show: false } }),
              Object.assign(AX(), { type: 'time', gridIndex: 1, min: x0, max: x1, splitLine: { show: false }, axisLabel: Object.assign({ formatter: TIME, hideOverlap: true }, lab) })],
      yAxis: [Object.assign(AX(), log ? { type: 'log', logBase: 10, min: lo / 1.12, max: hi * 1.12 } : { type: 'value', scale: true },
                            { gridIndex: 0, axisLabel: Object.assign({ formatter: v => nf(v), showMinLabel: !log, showMaxLabel: !log }, lab) }),
              Object.assign(AX(), { type: 'value', gridIndex: 1, max: 0, splitNumber: 2, axisLabel: Object.assign({ formatter: v => v + '%' }, lab) })],
      series,
    }, true);
  }

  function drawYears() {
    const c = chart('ybar');
    if (!c) return;
    if (!S) { c.clear(); return; }
    const b = cmpBase(), W = pin ? '기준' : '전', lab = { color: css('--muted'), fontSize: 11 };
    const ys = S.years.map(Y => String(Y.y)), pct = v => (v > 0 ? '+' : '') + v.toFixed(0) + '%';
    const now = S.years.map(Y => {
      const v = Y.e0 > 0 ? (Y.e1 / Y.e0 - 1) * 100 : null;
      return { value: v, itemStyle: { color: v >= 0 ? css('--good') : css('--bad') }, label: { position: v >= 0 ? 'top' : 'bottom' } };
    });
    const series = [{ name: '지금', type: 'bar', data: now, barMaxWidth: 48, z: 2,
                      label: { show: true, formatter: p => p.value === null ? '' : pct(p.value), color: css('--ink'), fontSize: 11 } }];
    if (b) series.push({ name: W, type: 'bar', barGap: '-100%', barMaxWidth: 48, z: 3,
                         data: S.years.map(Y => { const v = b.years.get(Y.y); return Number.isFinite(v) ? v * 100 : null; }),
                         itemStyle: { color: 'rgba(0,0,0,0)', borderColor: GHOST, borderWidth: 1.4, borderType: [4, 3] } });
    c.setOption({
      animation: false,
      grid: { left: 66, right: 16, top: 26, bottom: 26 },
      tooltip: Object.assign(TIP(), { trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(34,35,32,.05)' } },
        formatter: ps => ps[0].axisValue + '년 자산 변화' + ps.filter(p => p.value !== null && p.value !== undefined).map(p => '<br>' + p.seriesName + ' ' + pct(p.value)).join('') }),
      xAxis: Object.assign(AX(), { type: 'category', data: ys, axisLabel: lab, splitLine: { show: false } }),
      yAxis: Object.assign(AX(), { type: 'value', axisLabel: Object.assign({ formatter: v => v + '%' }, lab) }),
      series,
    }, true);
  }

  function yearsTable() {
    if (!S) { $('ytable').innerHTML = '<p class="empty">끝난 거래가 없습니다.</p>'; return; }
    const rows = S.years.map(Y => `<tr><td>${Y.y}</td><td class="num">${nf(Y.n)}</td><td class="num">${pc(Y.wins / Y.n, 0, false)}</td>` +
      `<td class="num ${Y.sum > 0 ? 'up' : 'down'}">${pc(Y.sum / Y.n, 3)}</td>` +
      `<td class="num ${Y.e1 >= Y.e0 ? 'up' : 'down'}">${Y.e0 > 0 ? pc(Y.e1 / Y.e0 - 1, 1) : '-'}</td>` +
      `<td class="num">${pc(Y.mdd, 1)}</td><td class="num">${Y.liq || ''}</td></tr>`).join('');
    $('ytable').innerHTML = '<table class="data"><thead><tr><th>연도</th><th class="num">거래</th><th class="num">이긴 비율</th><th class="num">거래당</th>' +
      `<th class="num">그해 자산</th><th class="num">그해 최대 낙폭</th><th class="num">강제청산</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  const tint = s => { const a = (0.06 + Math.min(1, Math.abs(s)) * 0.39).toFixed(2); return s >= 0 ? `rgba(45,122,75,${a})` : `rgba(192,57,43,${a})`; };
  function monthsTable() {
    if (!S) { $('mtable').innerHTML = '<p class="empty">끝난 거래가 없습니다.</p>'; return; }
    const head = '<tr><th class="y">연도</th>' + Array.from({ length: 12 }, (_, i) => `<th>${i + 1}월</th>`).join('') + '</tr>';
    const body = S.years.map(Y => `<tr><td class="y">${Y.y}</td>` + Array.from({ length: 12 }, (_, i) => {
      const m = S.months.get(Y.y * 100 + i + 1);
      if (!m || !(m.e0 > 0)) return '<td></td>';
      const r = m.e1 / m.e0 - 1;
      return `<td style="background:${tint(r / 0.25)}" title="${Y.y}-${p2(i + 1)} · 거래 ${m.n}건 · 자산 ${pc(r, 1)}">${r > 0 ? '+' : ''}${(r * 100).toFixed(0)}</td>`;
    }).join('') + '</tr>').join('');
    $('mtable').innerHTML = `<table class="data heat"><thead>${head}</thead><tbody>${body}</tbody></table>`;
  }

  function drawPrice() {
    const c = chart('price');
    if (!c) return;
    if (R.first === null) { c.clear(); return; }
    const cats = [], k = [];
    for (let D = R.first; D <= R.last; D++) { cats.push(ds(D)); k.push(E.daily(M, D) || ['-', '-', '-', '-']); }
    const ent = R.trades.map(t => ({ value: [t.D - R.first, t.entry], t, symbol: t.side === 1 ? 'triangle' : DOWN,
                                     itemStyle: { color: t.pnl > 0 ? css('--good') : css('--bad') } }));
    const z = keepZoom('price', c, R.first + ':' + R.last, [Math.max(0, 100 - 100 * 150 / Math.max(150, cats.length)), 100]), lab = { color: css('--muted'), fontSize: 11 };
    c.setOption({
      animation: false,
      grid: { left: 66, right: 16, top: 16, bottom: 66 },
      tooltip: Object.assign(TIP(), { trigger: 'item', formatter: q => {
        if (q.seriesType === 'candlestick') {
          const v = q.data;
          return `${cats[q.dataIndex]} 오전 9시부터<br>시가 ${PX(v[0])} · 종가 ${PX(v[1])}<br>저가 ${PX(v[2])} · 고가 ${PX(v[3])}`;
        }
        const t = q.data.t;
        return `${ds(t.D)} ${SIDE[t.side]} · ${kt(t.entryT)} 진입 ${PX(t.entry)}<br>${WHY[t.why]} ${PX(t.exitPx)} · 순손익 ${pc(t.pnl)}`;
      } }),
      xAxis: Object.assign(AX(), { type: 'category', data: cats, boundaryGap: true, splitLine: { show: false },
                                   axisLabel: Object.assign({ formatter: s => s.slice(2).replace(/-/g, '.'), hideOverlap: true }, lab) }),
      yAxis: Object.assign(AX(), { type: 'value', scale: true, axisLabel: Object.assign({ formatter: v => nf(v) }, lab) }),
      dataZoom: [{ type: 'inside', start: z[0], end: z[1], zoomOnMouseWheel: 'ctrl' },
                 { type: 'slider', height: 20, bottom: 16, start: z[0], end: z[1], borderColor: css('--line'), fillerColor: 'rgba(34,35,32,.08)',
                   handleStyle: { color: css('--char') }, moveHandleStyle: { color: css('--line-2') }, textStyle: { color: css('--muted') },
                   labelFormatter: i => cats[i] || '' }],
      series: [
        { name: '하루봉', type: 'candlestick', data: k, itemStyle: { color: '#93B8A0', color0: '#D9A39B', borderColor: '#93B8A0', borderColor0: '#D9A39B' } },
        { name: '진입', type: 'scatter', data: ent, symbolSize: 10, z: 5, itemStyle: { borderColor: css('--ink'), borderWidth: 0.8 } },
      ],
    }, true);
    c.off('click');
    c.on('click', q => pick(q.seriesName === '진입' ? q.data.t.D : R.first + q.dataIndex, true));
  }

  function pick(D, scroll) {
    sel = D;
    drawDay();
    document.querySelectorAll('#trades tr[data-d]').forEach(tr => tr.classList.toggle('pick', +tr.dataset.d === sel));
    if (scroll) $('daycard').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
  }

  const NOTRADE = { noTouch: '기준가에 닿지 않아 거래하지 않았습니다.', both: '같은 15분봉에서 양쪽 기준가에 다 닿아 쉬었습니다.' };
  function drawDay() {
    const c = chart('day'), x = sel === null || !M ? null : E.look(M, P, sel, null, false);
    const T = R ? R.trades : [], i = T.findIndex(t => t.D === sel);
    const prev = T.filter(t => t.D < sel).pop(), next = T.find(t => t.D > sel);
    $('day-prev').disabled = !prev; $('day-next').disabled = !next;
    $('day-prev').dataset.d = prev ? prev.D : ''; $('day-next').dataset.d = next ? next.D : '';
    if (!x) { $('day-title').textContent = '그날 15분봉'; $('day-facts').innerHTML = '<li>고른 날의 자료가 없습니다.</li>'; if (c) c.clear(); return; }
    const m = x.m, t = x.trade;
    $('day-title').textContent = `${ds(sel)} 15분봉` + (i >= 0 ? ` · 거래 ${nf(i + 1)} / ${nf(T.length)}` : '');
    const f = [`<li><b>${ds(sel)}</b> 오전 9시 ~ 다음 날 오전 9시 · ${m.key === 'spot' ? '현물' : '선물'} 가격</li>`];
    if (Number.isFinite(x.up)) f.push(`<li>시가 ${PX(m.od[x.d])} · 어제 변동폭 ${pc(x.range, 1, false)}<br>롱 기준가 <b>${PX(x.up)}</b> · 숏 기준가 <b>${PX(x.dn)}</b></li>`);
    if (x.allowUp !== undefined) f.push(`<li>${sidesText(x)}</li>`);
    if (t) {
      const move = t.side * (t.exitPx / t.entry - 1);
      f.push(`<li><b>${SIDE[t.side]}</b> ${kt(t.entryT)} 진입 ${PX(t.entry)}<br>${kt(t.exitT)} ${WHY[t.why]} ${PX(t.exitPx)}</li>`);
      f.push(t.why === 'liq'
        ? `<li>강제청산 가격에 닿아 이 거래의 증거금을 잃었습니다 · 순손익 <b class="down">${pc(t.pnl)}</b></li>`
        : `<li>가격 변화 ${pc(move)} · 펀딩 ${pc(-t.side * t.fs, 4)} · 수수료 ${pc(-2 * P.fee, 3)}<br>순손익 <b class="${t.pnl > 0 ? 'up' : 'down'}">${pc(t.pnl)}</b> → 자산 ${pc(P.lev * P.ratio * t.pnl)}</li>`);
    } else {
      const why = NOTRADE[x.status] || (x.status === 'filtered'
        ? (x.why === 'range' ? '어제 변동폭이 하한보다 작아 쉬었습니다.' : '방향 조건이 큰 추세와 맞지 않아 쉬었습니다.')
        : x.why === 'trend' ? '큰 추세 평균을 낼 자료가 모자라 쉬었습니다.' : '15분봉이 빠진 날이라 쉬었습니다.');
      f.push(`<li>${why}</li>`);
    }
    $('day-facts').innerHTML = f.join('');
    if (!c) return;
    const cats = [], k = [];
    let lo = Infinity, hi = -Infinity;
    for (let b = x.s0; b <= x.s1; b++) {
      cats.push(kt(m.t0 + b * BAR));
      if (isNaN(m.o[b])) { k.push(['-', '-', '-', '-']); continue; }
      k.push([m.o[b], m.c[b], m.l[b], m.h[b]]);
      lo = Math.min(lo, m.l[b]); hi = Math.max(hi, m.h[b]);
    }
    if (!Number.isFinite(lo)) { c.clear(); return; }
    const lines = [], lab = { color: css('--muted'), fontSize: 11 };
    const line = (y, name, color, live, pos) => {
      lo = Math.min(lo, y); hi = Math.max(hi, y);
      lines.push({ yAxis: y, lineStyle: { color, type: live ? 'dashed' : 'dotted', width: 1.2, opacity: live ? 1 : 0.5 },
                   label: { formatter: name + ' ' + PX(y) + (live ? '' : ' (안 봄)'), color, position: pos, fontSize: 11 } });
    };
    if (Number.isFinite(x.up)) line(x.up, '롱 기준가', css('--good'), x.allowUp !== false, 'insideEndTop');
    if (Number.isFinite(x.dn)) line(x.dn, '숏 기준가', css('--bad'), x.allowDn !== false, 'insideEndBottom');
    const marks = [];
    if (t) {
      marks.push({ value: [t.j - x.s0, t.entry], symbol: t.side === 1 ? 'triangle' : DOWN, symbolSize: 13,
                   itemStyle: { color: t.side === 1 ? css('--good') : css('--bad'), borderColor: css('--ink'), borderWidth: 1 } });
      marks.push({ value: [t.exitBar - x.s0, t.exitPx], symbol: 'diamond', symbolSize: 11, itemStyle: { color: css('--ink') } });
    }
    const pad = (hi - lo) * 0.06 || hi * 0.01;
    c.setOption({
      animation: false,
      grid: { left: 66, right: 16, top: 16, bottom: 30 },
      tooltip: Object.assign(TIP(), { trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: css('--line-2') } }, formatter: ps => {
        const q = ps.find(p => p.seriesType === 'candlestick');
        if (!q || q.data[0] === '-') return '';
        const v = q.data;
        return `${cats[q.dataIndex]}<br>시가 ${PX(v[0])} · 종가 ${PX(v[1])}<br>저가 ${PX(v[2])} · 고가 ${PX(v[3])}`;
      } }),
      xAxis: Object.assign(AX(), { type: 'category', data: cats, boundaryGap: true, splitLine: { show: false },
                                   axisLabel: Object.assign({ interval: 11, formatter: s => s.slice(6) }, lab) }),
      yAxis: Object.assign(AX(), { type: 'value', min: lo - pad, max: hi + pad, axisLabel: Object.assign({ formatter: v => nf(v), showMinLabel: false, showMaxLabel: false }, lab) }),
      series: [
        { type: 'candlestick', data: k, itemStyle: { color: css('--good'), color0: css('--bad'), borderColor: css('--good'), borderColor0: css('--bad') },
          markLine: { symbol: 'none', silent: true, data: lines } },
        { type: 'scatter', data: marks, z: 5, silent: true },
      ],
    }, true);
  }

  const PAGE = 50;
  function tradesTable() {
    const T = R.trades, n = T.length;
    if (!n) { $('trades').innerHTML = '<p class="empty">끝난 거래가 없습니다.</p>'; $('pager').innerHTML = ''; $('log-sub').textContent = ''; return; }
    const pages = Math.ceil(n / PAGE);
    page = Math.max(0, Math.min(page, pages - 1));
    const cap = V.capital, rows = [];
    for (let i = n - 1 - page * PAGE; i >= Math.max(0, n - (page + 1) * PAGE); i--) {
      const t = T[i];
      rows.push(`<tr data-d="${t.D}"${t.D === sel ? ' class="pick"' : ''}><td>${ds(t.D)}</td><td>${SIDE[t.side]}</td>` +
        `<td class="num">${kt(t.entryT)}</td><td class="num">${PX(t.entry)}</td><td class="num">${kt(t.exitT)}</td><td class="num">${PX(t.exitPx)}</td>` +
        `<td>${WHY[t.why]}</td><td class="num">${t.why === 'liq' ? '' : pc(-t.side * t.fs, 4)}</td>` +
        `<td class="num ${t.pnl > 0 ? 'up' : 'down'}">${pc(t.pnl)}</td><td class="num">${nf(cap * S.eq[i])}</td></tr>`);
    }
    $('trades').innerHTML = '<table class="data trades"><thead><tr><th>날짜</th><th>방향</th><th class="num">들어간 시각</th><th class="num">진입가</th>' +
      '<th class="num">나온 시각</th><th class="num">청산가</th><th>나온 까닭</th><th class="num">펀딩</th><th class="num">순손익</th><th class="num">자산 (USDT)</th>' +
      `</tr></thead><tbody>${rows.join('')}</tbody></table>`;
    $('log-sub').textContent = `최근 것부터 · ${nf(n)}건 · 줄을 누르면 그날 15분봉을 봅니다`;
    $('pager').innerHTML = pages > 1 ? `<button data-p="${page - 1}"${page === 0 ? ' disabled' : ''}>더 최근</button>` +
      `<span>${page + 1} / ${pages}</span><button data-p="${page + 1}"${page >= pages - 1 ? ' disabled' : ''}>더 이전</button>` : '';
  }

  const KS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8], NS = [0, 20, 50, 100, 200];
  function sweepGrid() {
    if (!M || !P) return;
    const res = E.sweep(M, P, KS, NS), met = V.metric;
    const cell = r => {
      if (!r.n) return '<td class="num">-</td>';
      const s = met === 'mean' ? r.mean / 0.003 : met === 'mult' ? Math.log(r.mult) / Math.log(4) : (r.mdd + 0.5) / 0.4;
      const v = met === 'mean' ? pc(r.mean, 3) : met === 'mult' ? '×' + r.mult.toFixed(2) : pc(r.mdd, 0);
      const cur = Math.abs(V.k - r.k) < 1e-9 && V.N === r.N;
      return `<td class="num${cur ? ' cur' : ''}" style="background:${tint(s)}" data-k="${r.k}" data-n="${r.N}" title="k ${r.k} · ${r.N ? r.N + '일 추세' : '추세 조건 없음'} · ${nf(r.n)}건">${v}<small>${nf(r.n)}건</small></td>`;
    };
    let html = '<table class="data sweep"><thead><tr><th>기준가 폭 k</th>' + NS.map(N => `<th class="num">${N ? N + '일 추세' : '추세 조건 없음'}</th>`).join('') + '</tr></thead><tbody>';
    KS.forEach((k, a) => { html += `<tr><td>× ${k.toFixed(1)}</td>` + NS.map((N, b) => cell(res[a * NS.length + b])).join('') + '</tr>'; });
    $('grid').innerHTML = html + '</tbody></table>';
  }

  // ---- 시세 받기 ----
  function loading(on, text, frac) {
    $('load').hidden = !on;
    if (!on) return;
    $('load-text').textContent = text;
    $('load-bar').style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
  }
  async function boot() {
    if (busy) return;
    busy = true;
    $('refresh').disabled = true;
    $('badge').textContent = '시세 받는 중';
    loading(true, '바이낸스 시세를 확인하는 중', 0);
    try {
      const D = await L.load((done, total, note) => loading(true, note || (total ? `15분봉 받는 중 ${nf(done)} / ${nf(total)}개` : '새로 나온 봉이 없습니다'), total ? done / total : 1));
      M = E.market(D.spot ? E.prep(D.spot, 'spot') : null, E.prep(D.fut, 'fut'));
      const inf = D.info, end = Math.min(Date.now(), inf.futTo + BAR);   // 진행 중인 봉은 지금 시각까지
      $('badge').textContent = '시세 ' + kt(end) + '까지';
      dataEnd = end;
      const pp = params(Object.assign({}, DEF, { period: 'paper' }));   // 기록 중인 규칙 그대로, 기록 시작일부터
      const pr = E.run(M, pp, {});
      paper = { r: pr, s: E.summarize(pr.trades, pp) };
      $('data-line').textContent = `지금 받은 시세: 선물 2019-09-08 ~ ${ymd(end)} ${kt(end, false)}` +
        (D.spot ? ', 현물 2017-08-17 ~ 2019-10-01.' : '.') +
        (inf.stored ? ' 이 브라우저에 저장해 두고 다음에는 새 봉만 받습니다.' : ' 이 브라우저는 저장을 막아 열 때마다 다시 받습니다.');
      const warn = (D.spot ? '' : '현물 자료를 받지 못해 2019-09 이전은 계산하지 않습니다. ') +
        (inf.error ? `시세를 다 받지 못해 받은 데까지로 계산했습니다 (${inf.error}). ` : '');
      $('notice').hidden = !warn;
      if (warn) $('notice').innerHTML = `<p class="err">${esc(warn)}'최신 시세로 다시 계산'을 누르면 이어서 받습니다.</p>`;
      render();
    } catch (e) {
      $('badge').textContent = '시세 없음';
      $('notice').hidden = false;
      $('notice').innerHTML = `<p class="err">바이낸스 시세를 받지 못했습니다 (${esc(e && e.message ? e.message : e)}). 인터넷 연결을 확인하고 '최신 시세로 다시 계산'을 눌러 주세요.</p>`;
    } finally {
      loading(false);
      busy = false;
      $('refresh').disabled = false;
    }
  }

  // ---- 입력 ----
  for (const id in SL) $(id).addEventListener('input', () => { V[id] = +$(id).value; $('o-' + id).textContent = SL[id](V[id]); changed(); });
  document.querySelectorAll('.seg').forEach(g => g.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const id = g.dataset.id;
    V[id] = id === 'N' ? +b.dataset.v : b.dataset.v;
    syncUI();
    if (id === 'metric') { store(); sweepGrid(); } else changed();
  }));
  $('funding').addEventListener('change', () => { V.funding = $('funding').checked; changed(); });
  $('logscale').addEventListener('change', () => { V.log = $('logscale').checked; store(); drawEquity(); });
  $('pin').addEventListener('click', () => {
    pin = !pin;
    base = pin ? last : null;   // 고정: 지금 결과와 계속 견준다. 풀기: 다음에 바꿀 때부터 다시 '바꾸기 전'
    if (M) { kpis(); drawEquity(); drawYears(); }
  });
  $('capital').addEventListener('input', () => { const v = +$('capital').value; if (v > 0) { V.capital = v; changed(); } });
  $('from').addEventListener('change', () => { V.from = $('from').value || '2018-04-01'; changed(); });
  $('to').addEventListener('change', () => { V.to = $('to').value; changed(); });
  $('reset').addEventListener('click', () => { V = Object.assign({}, DEF); syncUI(); changed(); });
  $('rule').addEventListener('click', () => { Object.assign(V, RULE); syncUI(); changed(); });
  $('refresh').addEventListener('click', boot);
  $('trades').addEventListener('click', e => { const tr = e.target.closest('tr[data-d]'); if (tr) pick(+tr.dataset.d, true); });
  $('pager').addEventListener('click', e => {
    const b = e.target.closest('button[data-p]');
    if (!b || b.disabled) return;
    page = +b.dataset.p;
    tradesTable();
  });
  $('day-prev').addEventListener('click', () => { if ($('day-prev').dataset.d) pick(+$('day-prev').dataset.d, false); });
  $('day-next').addEventListener('click', () => { if ($('day-next').dataset.d) pick(+$('day-next').dataset.d, false); });
  $('grid').addEventListener('click', e => {
    const td = e.target.closest('td[data-k]');
    if (!td) return;
    V.k = +td.dataset.k; V.N = +td.dataset.n;
    syncUI();
    changed();
  });
  let rt = 0;
  addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => Object.values(charts).forEach(c => c.resize()), 120); });

  // 탭: 누르면 그 칸의 머리가 탭 줄 바로 아래에 오게 하고, 지금 보고 있는 칸을 표시
  const nav = document.querySelector('.tabs'), tabs = [...nav.querySelectorAll('a')];
  const secs = tabs.map(a => document.querySelector(a.getAttribute('href')));
  const headBottom = () => nav.getBoundingClientRect().bottom;
  const mark = on => tabs.forEach(a => { a.classList.toggle('on', a === on); if (a === on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
  function spyNow() {
    const line = headBottom() + 24;
    let on = tabs[0];
    let top = -Infinity;   // 탭 줄 아래에 머리가 올라온 칸 가운데 가장 아래 것 (좁은 화면에서는 칸 순서가 탭 순서와 다를 수 있음)
    secs.forEach((x, i) => { if (!x) return; const t = x.getBoundingClientRect().top; if (t <= line && t > top) { top = t; on = tabs[i]; } });
    if (scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 2) on = tabs[tabs.length - 1];
    mark(on);
  }
  tabs.forEach((a, i) => a.addEventListener('click', e => {
    if (!secs[i]) return;
    e.preventDefault();
    const y = Math.max(0, Math.round(secs[i].getBoundingClientRect().top + scrollY - headBottom() - 12));
    scrollTo(0, !i && y < innerHeight * .5 ? 0 : y);   // 첫 탭: 넓은 화면은 맨 위로, 설정이 먼저 나오는 좁은 화면은 그 칸으로
    mark(a);
    nav.scrollLeft = Math.max(0, a.offsetLeft - nav.clientWidth / 2 + a.offsetWidth / 2);
    try { history.replaceState(null, '', a.getAttribute('href')); } catch (err) { /* 파일로 열었을 때 막히면 넘어감 */ }
  }));
  let spy = 0;
  addEventListener('scroll', () => { if (!spy) spy = requestAnimationFrame(() => { spy = 0; spyNow(); }); }, { passive: true });

  $('more').open = ['minRange', 'ratio', 'fee', 'slip', 'funding'].some(k => V[k] !== RULE[k]) || V.capital !== DEF.capital;
  if (typeof echarts === 'undefined') $('eq').innerHTML = '<p class="empty">그래프 도구를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요. 숫자와 표는 그대로 계산합니다.</p>';
  syncUI();
  boot();
})();
