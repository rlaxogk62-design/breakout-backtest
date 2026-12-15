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
  const DEF = Object.assign({ period: 'all', from: '2018-04-01', to: '', capital: 1000, metric: 'mean', log: true,
                              iv: '15m', lstep: 'y', lwin: '0', lmet: 't' }, RULE);   // iv: 봉 그래프 간격, l…: 학습 과정 탭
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
    heroResult(); basisCard(); kpis(); drawEquity(); infoNote(); todayCard(); drawK('keep'); dayFacts(); drawYears(); yearsTable(); monthsTable(); tradesTable();
    last = cur;
    setTimeout(() => { sweepGrid(); learn(); }, 0);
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

  // ---- 봉 그래프: 바이낸스 화면처럼 (봉 · 이동평균 7/25/99 · 거래량 · 오른쪽 가격 눈금 · 위쪽 숫자 줄) ----
  // 15분봉이 기본이고 1시간 · 4시간 · 1일은 15분봉을 묶어 만든다. 봉은 2,400개씩 올려 두고 끝에 가까워지면 옆 구간으로 바꾼다
  const IV = { '15m': 1, '1h': 4, '4h': 16, '1d': 96 }, IVN = { '15m': '15분', '1h': '1시간', '4h': '4시간', '1d': '1일' };
  const VIEW = { '15m': [100, 110], '1h': [72, 48], '4h': [120, 30], '1d': [150, 20] };   // 고른 날 첫 봉의 앞 · 뒤로 보이는 봉 수
  const BN = { up: '#0ECB81', dn: '#F6465D', ma: ['#F0B90B', '#EB40B5', '#B385F8'], text: '#A9A89F', grid: 'rgba(255,255,255,.06)' };
  const MA = [7, 25, 99], WIN = 2400, HOUR = 3600000;
  const SP = [HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 4 * DAY, 7 * DAY, 14 * DAY];
  const K = { g0: 0, n: 0, a: 0, b: 0, cd: null, ma: null, looks: new Map(), iv: '', tm: 0, bound: false, down: null };
  const kT0 = () => (M.spot || M.fut).t0;
  const kTotal = () => Math.ceil((M.fut.t0 + M.fut.n * BAR - kT0()) / (IV[V.iv] * BAR));
  const kTime = t => ymd(t) + ' ' + kt(t, false);
  const kLook = D => {
    if (!K.looks.has(D)) {
      const on = D >= P.from && D < P.to;
      let x = on ? E.look(M, P, D, null, false) : null;
      if (!x && on && D === M.dayEnd - 1) {   // 아직 끝나지 않은 오늘: 기준가와 지금 상태
        const o = E.today(M, P);
        if (o && o.D === D) x = { D, up: o.up, dn: o.dn, allowUp: !!o.allowUp, allowDn: !!o.allowDn, status: 'today', now: o };
      }
      K.looks.set(D, x);
    }
    return K.looks.get(D);
  };

  // g 번째 봉: 15분봉 여러 개를 한 봉으로. 그 시각에 쓰는 가격(2019-10-01 전 현물, 그 뒤 선물)에서
  function candle(g) {
    const step = IV[V.iv], t = kT0() + g * step * BAR, m = t / DAY < E.SWITCH ? M.spot : M.fut;
    if (!m) return null;
    const i0 = Math.round((t - m.t0) / BAR);
    let o = NaN, h = NaN, l = NaN, c = NaN, v = 0;
    for (let i = Math.max(0, i0); i < i0 + step && i < m.n; i++) {
      if (isNaN(m.c[i])) continue;
      if (isNaN(o)) o = m.o[i];
      c = m.c[i];
      if (!(h >= m.h[i])) h = m.h[i];
      if (!(l <= m.l[i])) l = m.l[i];
      if (m.v) v += m.v[i];
    }
    return isNaN(o) ? null : { t, o, h, l, c, v };
  }

  // 시간 눈금: 보이는 폭에 맞춰 1시간 ~ 2주 간격, 더 넓으면 달 첫날. 하루의 시작(한국 오전 9시)에는 날짜를 쓴다
  function kTick(t) {
    let span = K.b - K.a + 1;
    try { const ex = charts.kc.getModel().getComponent('xAxis', 1).axis.scale.getExtent(); span = ex[1] - ex[0] + 1; } catch (e) { /* 처음 그릴 때 */ }
    const unit = IV[V.iv] * BAR, want = span * unit / (innerWidth >= 900 ? 9 : 4);
    const sp = SP.find(x => x >= want && x % unit === 0);
    if (sp) return t % sp === 0;
    const d = new Date(t), ms = want < 45 * DAY ? 1 : want < 120 * DAY ? 3 : want < 240 * DAY ? 6 : 12;
    return t % DAY === 0 && d.getUTCDate() === 1 && d.getUTCMonth() % ms === 0;
  }
  function kLabel(t) {
    if (t % DAY) return kt(t, false);
    const d = new Date(t);
    return d.getUTCDate() > 1 ? (d.getUTCMonth() + 1) + '/' + d.getUTCDate() : d.getUTCMonth() ? (d.getUTCMonth() + 1) + '월' : d.getUTCFullYear() + '년';
  }

  // 위쪽 숫자 줄: 가리킨 봉(없으면 보이는 마지막 봉)의 시가 · 고가 · 저가 · 종가, 이동평균, 거래량, 그날의 기준가와 거래
  function kRead(i) {
    const el = $('k-read');
    if (!K.cd) return;
    if (i == null || !(i >= 0)) i = K.b - K.g0;
    i = Math.max(0, Math.min(K.n - 1, Math.round(i)));
    let x = K.cd[i];
    for (let j = i; !x && j >= 0; j--) if (K.cd[j]) { x = K.cd[j]; i = j; }
    if (!x) { el.innerHTML = '<div>이 구간에는 시세가 없습니다.</div>'; return; }
    const cl = x.c >= x.o ? 'u' : 'd', D = Math.floor(x.t / DAY), q = kLook(D), day = ds(D).slice(5);
    $('k-src').textContent = (D < E.SWITCH ? '현물' : '무기한 선물') + ' · ' + IVN[V.iv] + '봉';
    let rule;
    if (q && Number.isFinite(q.up)) {
      const t = q.trade, o = q.now;
      const off = on => on ? '' : '<span class="x">안 봄</span>';
      rule = `${day} 롱 기준가 <b class="u">${PX(q.up)}</b>${off(q.allowUp)} · 숏 기준가 <b class="d">${PX(q.dn)}</b>${off(q.allowDn)} · ` +
        (t ? `<b class="${t.side === 1 ? 'u' : 'd'}">${SIDE[t.side]}</b> ${kt(t.entryT, false)} 진입 ${PX(t.entry)} → ${kt(t.exitT)} ${WHY[t.why]} ${PX(t.exitPx)} · 순손익 <b class="${t.pnl > 0 ? 'u' : 'd'}">${pc(t.pnl)}</b>`
           : o ? (o.status === 'open' ? `<b class="${o.side === 1 ? 'u' : 'd'}">${SIDE[o.side]}</b> ${kt(o.entryT, false)} 진입 ${PX(o.entry)} · 지금 나오면 순손익 <b class="${o.pnl > 0 ? 'u' : 'd'}">${pc(o.pnl)}</b>`
                  : o.status === 'waiting' ? '오늘 · 아직 기준가에 닿지 않음' : o.status === 'both' ? '오늘 · 같은 15분에 양쪽 다 닿아 쉼' : '오늘 · 조건에 맞지 않아 쉼')
           : q.status === 'noTouch' ? '기준가에 닿지 않음' : q.status === 'both' ? '같은 15분에 양쪽 다 닿아 쉼' : '조건에 맞지 않아 쉼');
    } else rule = q ? day + ' 15분봉이 빠진 날이라 쉼' : day + ' 고른 기간 밖';
    const num = (k, v) => `${k} <b class="${cl}">${v}</b>`;
    el.innerHTML = `<div><span class="t">${kTime(x.t)}</span> ${num('시가', PX(x.o))} ${num('고가', PX(x.h))} ${num('저가', PX(x.l))} ${num('종가', PX(x.c))} ` +
      `${num('변동', pc(x.c / x.o - 1))} ${num('진폭', pc((x.h - x.l) / x.l, 2, false))}</div>` +
      '<div>' + MA.map((p, m) => `<span class="m${m}">MA(${p}) ${Number.isFinite(K.ma[m][i]) ? PX(K.ma[m][i]) : '-'}</span>`).join(' ') +
      ` ${num('Vol(BTC)', nf(x.v, x.v < 100 ? 2 : 0))}</div><div>${rule}</div>`;
  }

  function kBind(c) {
    if (K.bound) return;
    K.bound = true;
    c.on('datazoom', () => {
      const o = (c.getOption().dataZoom || [])[0];
      if (!o || !Number.isFinite(o.startValue)) return;
      K.a = K.g0 + Math.round(o.startValue); K.b = K.g0 + Math.round(o.endValue);
      kRead(null);
      clearTimeout(K.tm);   // 올려 둔 봉의 끝에 가까워지면 손을 멈춘 뒤 옆 구간으로 바꾼다
      K.tm = setTimeout(() => { if ((K.a - K.g0 < 80 && K.g0 > 0) || (K.g0 + K.n - 1 - K.b < 80 && K.g0 + K.n < kTotal())) drawK('keep'); }, 160);
    });
    c.on('updateAxisPointer', ev => { const a = (ev.axesInfo || []).find(x => x.axisDim === 'x'); kRead(a ? a.value : null); });
    const zr = c.getZr();
    zr.on('mousedown', ev => { K.down = [ev.offsetX, ev.offsetY]; });
    zr.on('click', ev => {
      const at = [ev.offsetX, ev.offsetY];
      if (K.down && Math.hypot(at[0] - K.down[0], at[1] - K.down[1]) > 4) return;   // 끌어서 옮긴 것은 누른 것으로 치지 않는다
      if (!c.containPixel({ gridIndex: 0 }, at) && !c.containPixel({ gridIndex: 1 }, at)) return;
      const p = c.convertFromPixel({ gridIndex: 0 }, at), x = p && K.cd[Math.round(p[0])];
      if (x) choose(Math.floor(x.t / DAY));
    });
    zr.on('globalout', () => kRead(null));
  }

  // mode 'pick': 고른 날이 보이게 옮긴다. 'keep': 보던 곳 그대로 (값이 바뀌었거나 옆 구간이 필요할 때)
  function drawK(mode) {
    if (!M || !P) return;
    const c = chart('kc'), step = IV[V.iv] || (V.iv = '15m', 1), unit = step * BAR, T0 = kT0(), total = kTotal();
    if (sel === null) sel = M.dayEnd - 1;
    if (mode === 'pick' || K.iv !== V.iv || !K.cd) {
      const g = Math.floor((sel * DAY - T0) / unit), v = VIEW[V.iv];
      K.a = g - v[0]; K.b = g + v[1];
      if (K.b > total - 1 - v[1] / 2) K.b = total - 1;   // 끝이 가까우면 가장 최근 봉까지 보여 준다
    }
    K.iv = V.iv;
    const w = Math.max(20, Math.min(1200, total - 1, K.b - K.a));
    if (K.b > total - 1) K.b = total - 1;
    K.a = K.b - w;
    if (K.a < 0) { K.a = 0; K.b = w; }
    K.looks.clear();
    K.n = Math.min(WIN, total);
    K.g0 = Math.max(0, Math.min(total - K.n, Math.round((K.a + K.b) / 2 - K.n / 2)));
    const n = K.n, lead = MA[2] - 1, all = [];
    for (let g = K.g0 - lead; g < K.g0 + n; g++) all.push(g < 0 ? null : candle(g));
    const cd = K.cd = all.slice(lead);
    K.ma = MA.map(p => {
      const out = new Array(n).fill('-');
      let s = 0, cnt = 0;
      for (let i = 0; i < all.length; i++) {
        if (all[i]) { s += all[i].c; cnt++; }
        if (i >= p && all[i - p]) { s -= all[i - p].c; cnt--; }
        if (i >= lead && cnt === p) out[i - lead] = s / p;
      }
      return out;
    });
    kRead(null);
    if (!c) return;
    kBind(c);

    const cats = new Array(n), kd = new Array(n), vd = new Array(n);
    for (let i = 0; i < n; i++) {
      const x = cd[i];
      cats[i] = String(T0 + (K.g0 + i) * unit);
      kd[i] = x ? [x.o, x.c, x.l, x.h] : ['-', '-', '-', '-'];
      vd[i] = x ? { value: x.v, itemStyle: { color: x.c >= x.o ? 'rgba(14,203,129,.45)' : 'rgba(246,70,93,.45)' } } : '-';
    }
    // 날마다: 기준가 선(롱 초록 · 숏 빨강, 큰 추세 때문에 안 보는 쪽은 흐리게), 들어간 곳 · 나온 곳
    const idx = t => Math.floor((t - T0) / unit) - K.g0, inside = i => i >= 0 && i < n;
    const d0 = Math.floor((T0 + K.g0 * unit) / DAY), d1 = Math.floor((T0 + (K.g0 + n) * unit - 1) / DAY);
    const th = {}, ent = [], out = [], link = [], marks = [], band = [];
    const seg = (name, i0, i1, y) => { const a = th[name] || (th[name] = new Array(n).fill('-')); for (let i = Math.max(0, i0); i <= i1 && i < n; i++) a[i] = y; };
    for (let D = d0; D <= d1; D++) {
      const i0 = idx(D * DAY), i1 = idx((D + 1) * DAY) - 1;
      if (step < 16 && inside(i0) && i0 > 0) marks.push({ xAxis: i0, lineStyle: { color: 'rgba(255,255,255,.09)', type: 'solid', width: 1 }, label: { show: false } });
      if (D === sel && i1 >= 0 && i0 < n) band.push([{ xAxis: Math.max(0, i0) }, { xAxis: Math.min(n - 1, i1) }]);
      const x = kLook(D);
      if (!x) continue;
      if (step < 96 && Number.isFinite(x.up)) {
        const par = D & 1 ? 'b' : 'a';   // 이웃한 날의 선이 서로 이어지지 않게 짝수 날 · 홀수 날을 따로 그린다
        seg('u' + par + (x.allowUp ? 1 : 0), i0, i1, x.up);
        seg('d' + par + (x.allowDn ? 1 : 0), i0, i1, x.dn);
      }
      const t = x.trade, o = x.now;
      if (o && o.status === 'open' && inside(idx(o.entryT))) {
        const col = o.side === 1 ? BN.up : BN.dn;
        ent.push({ value: [idx(o.entryT), o.entry], symbol: o.side === 1 ? 'triangle' : DOWN, itemStyle: { color: col },
                   label: { show: step < 16, formatter: SIDE[o.side], position: o.side === 1 ? 'bottom' : 'top', color: col, fontSize: 11, fontWeight: 700 } });
      }
      if (!t) continue;
      const ei = idx(t.entryT), xi = idx(t.exitT), col = t.side === 1 ? BN.up : BN.dn;
      if (inside(ei)) ent.push({ value: [ei, t.entry], symbol: t.side === 1 ? 'triangle' : DOWN, itemStyle: { color: col },
                                 label: { show: step < 16, formatter: SIDE[t.side], position: t.side === 1 ? 'bottom' : 'top', color: col, fontSize: 11, fontWeight: 700 } });
      if (inside(xi)) out.push({ value: [xi, t.exitPx] });
      if (step < 96 && inside(ei) && inside(xi)) link.push({ coords: [[ei, t.entry], [xi, t.exitPx]], lineStyle: { color: t.pnl > 0 ? BN.up : BN.dn } });
    }
    let li = n - 1;
    while (li >= 0 && !cd[li]) li--;
    if (K.g0 + n >= total && li >= 0) {   // 지금 가격
      const x = cd[li], col = x.c >= x.o ? BN.up : BN.dn;
      marks.push({ yAxis: x.c, lineStyle: { color: col, type: 'dotted', width: 1 },
                   label: { show: true, position: 'end', formatter: PX(x.c), color: '#fff', backgroundColor: col, padding: [3, 5], borderRadius: 2, fontSize: 11 } });
    }
    const lab = { color: BN.text, fontSize: 11 }, axl = { lineStyle: { color: 'rgba(255,255,255,.14)' } }, R0 = innerWidth >= 600 ? 70 : 58;
    const series = [
      { name: '봉', type: 'candlestick', data: kd, z: 4, itemStyle: { color: BN.up, color0: BN.dn, borderColor: BN.up, borderColor0: BN.dn },
        markLine: { symbol: 'none', silent: true, animation: false, data: marks },
        markArea: { silent: true, animation: false, itemStyle: { color: 'rgba(216,239,114,.07)' }, data: band } },
      ...MA.map((p, m) => ({ name: 'MA' + p, type: 'line', data: K.ma[m], showSymbol: false, silent: true, z: 3, lineStyle: { color: BN.ma[m], width: 1 } })),
      ...Object.keys(th).map(name => ({ name: '기준가', type: 'line', data: th[name], showSymbol: false, silent: true, z: 5,
        lineStyle: { color: name[0] === 'u' ? BN.up : BN.dn, width: 1.2, type: [5, 4], opacity: name[2] === '1' ? 1 : .3 } })),
      { name: '진입에서 청산', type: 'lines', coordinateSystem: 'cartesian2d', data: link, silent: true, z: 6, symbol: 'none', clip: true, lineStyle: { width: 1.2, type: 'dotted', opacity: .9 } },
      { name: '진입', type: 'scatter', data: ent, symbolSize: step < 16 ? 12 : 8, silent: true, z: 7, itemStyle: { borderColor: '#fff', borderWidth: 1 } },
      { name: '청산', type: 'scatter', data: out, symbol: 'diamond', symbolSize: step < 16 ? 10 : 7, silent: true, z: 7, itemStyle: { color: '#fff', borderColor: '#222320', borderWidth: 1 } },
      { name: '거래량', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vd, silent: true, barWidth: '70%' },
    ];
    c.setOption({
      animation: false,
      grid: [{ left: 6, right: R0, top: 10, bottom: '25%' }, { left: 6, right: R0, top: '79%', bottom: 24 }],
      tooltip: { trigger: 'axis', showContent: false, axisPointer: { type: 'cross', lineStyle: { color: 'rgba(255,255,255,.4)', type: 'dashed' }, crossStyle: { color: 'rgba(255,255,255,.4)' } } },
      axisPointer: { link: [{ xAxisIndex: 'all' }], label: { backgroundColor: '#4A4B45', color: '#fff', fontSize: 11 } },
      dataZoom: [{ type: 'inside', xAxisIndex: [0, 1], startValue: K.a - K.g0, endValue: K.b - K.g0, zoomOnMouseWheel: 'ctrl', minValueSpan: 20, maxValueSpan: 1200 }],
      xAxis: [
        { type: 'category', gridIndex: 0, data: cats, boundaryGap: true, axisLine: axl, axisTick: { show: false }, axisLabel: { show: false }, splitLine: { show: false },
          axisPointer: { label: { show: false } } },
        { type: 'category', gridIndex: 1, data: cats, boundaryGap: true, axisLine: axl, axisTick: { show: false }, splitLine: { show: false },
          axisLabel: Object.assign({ interval: (i, v) => kTick(+v), formatter: v => kLabel(+v) }, lab), axisPointer: { label: { formatter: q => kTime(+q.value) } } }],
      yAxis: [
        { type: 'value', gridIndex: 0, position: 'right', scale: true, axisLine: { show: false }, axisTick: { show: false }, splitLine: { lineStyle: { color: BN.grid } },
          axisLabel: Object.assign({ formatter: v => nf(v, v < 1000 ? 1 : 0) }, lab), axisPointer: { label: { formatter: q => PX(q.value) } } },
        { type: 'value', gridIndex: 1, position: 'right', splitNumber: 2, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
          axisLabel: Object.assign({ formatter: v => v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'K' : nf(v), showMinLabel: false }, lab), axisPointer: { label: { show: false } } }],
      series,
    }, { replaceMerge: ['series'] });
  }

  // 날을 고른다: 봉 그래프에 그날을 표시하고 아래에 그날 내용을 적는다. move 면 그날이 보이게 옮긴다
  function choose(D, move) {
    sel = D;
    drawK(move ? 'pick' : 'keep');
    dayFacts();
    document.querySelectorAll('#trades tr[data-d]').forEach(tr => tr.classList.toggle('pick', +tr.dataset.d === sel));
  }
  function pick(D, scroll) {
    choose(D, true);
    if (scroll) $('kcard').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
  }
  function kZoom(f) {
    const mid = (K.a + K.b) / 2, w = Math.max(20, Math.min(1200, Math.round((K.b - K.a) * f)));
    K.a = Math.round(mid - w / 2); K.b = K.a + w;
    drawK('keep');
  }

  const NOTRADE = { noTouch: '기준가에 닿지 않아 거래하지 않았습니다.', both: '같은 15분봉에서 양쪽 기준가에 다 닿아 쉬었습니다.' };
  function dayFacts() {
    const x = sel === null || !M ? null : E.look(M, P, sel, null, false);
    const T = R ? R.trades : [], i = T.findIndex(t => t.D === sel);
    const prev = T.filter(t => t.D < sel).pop(), next = T.find(t => t.D > sel);
    $('day-prev').disabled = !prev; $('day-next').disabled = !next;
    $('day-prev').dataset.d = prev ? prev.D : ''; $('day-next').dataset.d = next ? next.D : '';
    if (sel !== null) $('k-date').value = ds(sel);
    if (!x) {
      const live = sel !== null && M && sel === M.dayEnd - 1;
      $('day-title').textContent = sel === null ? '고른 날' : ds(sel) + (live ? ' · 오늘' : '');
      $('day-facts').innerHTML = live ? '<li>아직 끝나지 않은 날입니다. 기준가와 지금 상태는 그래프 위 숫자 줄과 아래 오늘 칸에 있습니다.</li>' : '<li>고른 날의 자료가 없습니다.</li>';
      return;
    }
    const m = x.m, t = x.trade;
    $('day-title').textContent = ds(sel) + (i >= 0 ? ` · 거래 ${nf(i + 1)} / ${nf(T.length)}` : '');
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

  // ---- 학습 과정: 그날까지의 자료로만 k 와 큰 추세를 골랐다면 ----
  // 후보는 '주변 설정' 표와 같은 30가지. 나머지 값(방향 · 보유 · 손절 · 레버리지 · 비용)은 왼쪽 설정 그대로
  const START = E.dayOf('2018-04-01'), FIRST = E.dayOf('2019-01-01'), HOLD = E.dayOf('2026-01-01');
  const LSTEP = { y: 12, h: 6, q: 3 }, LNAME = { t: 't값', mean: '거래당 순수익', sum: '순수익 합계' }, MINN = 20;
  let LC = null, LW = null, lgen = 0, lsel = -1, lkey = '';
  const knText = (g, d = 1) => 'k × ' + g.k.toFixed(d) + ' · ' + (g.N ? g.N + '일 추세' : '추세 없음');
  const scoreText = (met, s) => !s.n || !Number.isFinite(s[met]) ? '-' : met === 't' ? s.t.toFixed(2) : met === 'mean' ? pc(s.mean, 3) : pc(s.sum, 1);
  const growth = (trades, i, j, f) => { let e = 1; for (let x = i; x < j; x++) e *= Math.max(0, 1 + f * trades[x].pnl); return e; };
  const ud = x => x >= 0 ? 'up' : 'down';

  // 후보마다 전체 기간을 한 번씩 돌려 둔다 (조금씩 나눠서 — 그사이 값을 또 바꾸면 그만둔다)
  function learn() {
    if (!M) return;
    const B = params(), key = JSON.stringify([B.dir, B.minRange, B.hold, B.sl, B.tp, B.lev, B.fee, B.slip, B.funding, M.dayEnd, M.fut.n]);
    if (LC && LC.key === key) { lgen++; learnDraw(); return; }
    const g = ++lgen, list = [], jobs = [];
    for (const k of KS) for (const N of NS) jobs.push([k, N]);
    $('learn').classList.add('busy');
    (function next(i) {
      if (g !== lgen) return;
      const t = performance.now();
      while (i < jobs.length && performance.now() - t < 30) { list.push(E.candidate(M, B, jobs[i][0], jobs[i][1], START)); i++; }
      if (i < jobs.length) setTimeout(() => next(i), 0);
      else { LC = { key, cands: list }; learnDraw(); }
    })(0);
  }

  function learnDraw() {
    $('learn').classList.remove('busy');
    const B = params(), cands = LC.cands, end = M.dayEnd, win = (+V.lwin || 0) * 365, met = V.lmet in LNAME ? V.lmet : 't';
    const opt = { metric: met, minN: MINN, rest: true };
    const W = E.walk(cands, E.steps(START, FIRST, end, LSTEP[V.lstep] || 12, win), opt);
    const H = E.walk(cands, [{ a: win ? Math.max(START, HOLD - win) : START, b: HOLD, s: HOLD, e: end }], opt).steps[0];   // 2026년을 통째로 뺀 한 번
    const fix = E.candidate(M, B, B.k, B.N, START), fs = E.span(fix, FIRST, end);   // 지금 화면의 k · N 을 처음부터 끝까지
    const key = V.lstep + '/' + W.steps.length;
    if (lkey !== key || lsel < 0 || lsel >= W.steps.length) lsel = W.steps.length - 1;
    lkey = key;
    LW = { W, H, B, met, cands, fix, end, f: B.lev * B.ratio, S1: E.summarize(W.trades, B), fixT: fix.trades.slice(fs.i, fs.j) };
    LW.S0 = E.summarize(LW.fixT, B);
    LW.rows = W.steps.map(st => {
      const g = st.pick >= 0 ? st.grid[st.pick] : null, x = E.span(fix, st.s, st.e);
      return { st, g, gr: g ? growth(cands[st.pick].trades, g.test.i, g.test.j, LW.f) - 1 : 0, fx: x, fgr: growth(fix.trades, x.i, x.j, LW.f) - 1 };
    });
    learnLead(); learnKpis(); learnSteps(); learnEq(); learnDetail(); learnTable(); flowDraw();
  }

  function learnLead() {
    const { H, B, met, cands, fix, f, end } = LW;
    if (end <= HOLD) { $('l-lead').textContent = '받은 시세에 2026년이 없습니다.'; return; }
    const g = H.pick >= 0 ? H.grid[H.pick] : null, fx = E.span(fix, H.s, H.e), fgr = growth(fix.trades, fx.i, fx.j, f) - 1;
    const now = ` 같은 기간에 지금 화면 값(${knText(B, 2)})을 그대로 썼다면 ${nf(fx.n)}건 · 자산 <b class="${ud(fgr)}">${pc(fgr, 1)}</b>입니다.`;
    if (!g) { $('l-lead').innerHTML = `<b>${ds(H.a)} ~ ${ds(H.b - 1)}</b> 자료에서는 어느 후보도 ${LNAME[met]}이 0을 넘지 못해 <b>2026년은 쉽니다</b>.` + now; return; }
    const gr = growth(cands[H.pick].trades, g.test.i, g.test.j, f) - 1;
    $('l-lead').innerHTML = `<b>${ds(H.a)} ~ ${ds(H.b - 1)}</b> 자료만 보고 고르면 <b>${knText(g)}</b>입니다 (그 기간 거래 ${nf(g.train.n)}건, ${LNAME[met]} ${scoreText(met, g.train)}). ` +
      `고를 때 쓰지 않은 <b>${ds(H.s)} ~ ${ds(H.e - 1)}</b>에 그 값으로 거래하면 <b>${nf(g.test.n)}건 · 거래당 ${pc(g.test.mean, 3)} · 자산 <span class="${ud(gr)}">${pc(gr, 1)}</span></b>입니다.` + now;
  }

  function learnKpis() {
    const { S1, S0, B } = LW, cap = V.capital, from = ds(FIRST);
    const fixed = S0 ? kpi({ k: '지금 화면 값을 고정했다면', v: nf(cap * S0.mult), unit: 'USDT', s: `${knText(B, 2)} · ×${S0.mult.toFixed(2)}`,
                             title: '전체 기간을 본 뒤에 고른 값이라, 그때는 알 수 없던 것을 알고 한 셈입니다' }) : '';
    if (!S1) { $('l-kpis').innerHTML = kpi({ k: '그때그때 고른 값으로', v: '0', unit: '건', s: '모든 구간을 쉬었습니다' }) + fixed; return; }
    $('l-kpis').innerHTML = [
      kpi({ k: '그때그때 고른 값으로', v: nf(cap * S1.mult), unit: 'USDT', cls: 'main' + (S1.mult < 1 ? ' lose' : ''), s: `${from}부터 · 시작 ${nf(cap)} · ×${S1.mult.toFixed(2)}`,
            title: '구간마다 그 전 자료로만 고른 값으로 거래한 결과를 이어 붙인 것' }),
      fixed,
      kpi({ k: '거래당 순수익', v: pc(S1.mean, 3), cls: S1.mean > 0 ? 'good' : 'bad',
            s: `t ${Number.isFinite(S1.t) ? S1.t.toFixed(2) : '-'} · ${nf(S1.n)}건` + (S0 ? ` · 고정 ${pc(S0.mean, 3)}` : '') }),
      kpi({ k: '최대 낙폭', v: pc(S1.mdd, 1), s: S0 ? `고정 ${pc(S0.mdd, 1)}` : '' }),
    ].join('');
  }

  // 계단 그림: 줄마다 한 구간. 옅은 띠 = 값을 고를 때 본 자료, 숯빛 띠 = 그 값으로 거래한 기간
  function learnSteps() {
    const { rows, end } = LW, w = end - START, pos = D => (D - START) / w * 100;
    const bar = (cls, a, b, text) => `<i class="${cls}" style="left:${pos(a).toFixed(2)}%;width:${(pos(b) - pos(a)).toFixed(2)}%">${text || ''}</i>`;
    let yrs = '';
    for (let y = 2019; E.dayOf(y + '-01-01') < end; y++) yrs += `<span style="left:${pos(E.dayOf(y + '-01-01')).toFixed(2)}%">${y}</span>`;
    $('l-steps').className = 'wf ' + V.lstep;
    $('l-steps').innerHTML = '<div class="wfhead"><span><span class="lg"><i class="tr"></i>값을 고를 때 본 자료</span><span class="lg"><i class="te"></i>그 값으로 거래한 기간</span></span><span>고른 값</span><span>그 기간 자산</span></div>' +
      rows.map((r, i) => {
        const st = r.st, tip = `${ds(st.a)} ~ ${ds(st.b - 1)} 자료로 골라 ${ds(st.s)} ~ ${ds(st.e - 1)}에 적용`;
        return `<button class="wfrow${i === lsel ? ' on' : ''}" data-i="${i}" aria-pressed="${i === lsel}" title="${tip}"><span class="wfbar">` +
          bar('tr', st.a, st.b) + bar('te', st.s, st.e, V.lstep === 'y' ? new Date(st.s * DAY).getUTCFullYear() : '') +
          `</span><span class="wfpick">${r.g ? knText(r.g) : '쉼'}</span><span class="wfres ${r.g ? ud(r.gr) : ''}">${r.g ? pc(r.gr, 0) : '-'}</span></button>`;
      }).join('') + `<div class="wfyrs"><span class="wfbar">${yrs}</span></div>`;
  }

  function learnEq() {
    const c = chart('leq');
    if (!c) return;
    const { W, S1, S0, fixT, rows, end } = LW, cap = V.capital, x0 = FIRST * DAY, x1 = end * DAY, wide = innerWidth >= 600;
    const line = (T, S) => { const d = [[x0, cap]]; if (S) { T.forEach((t, i) => d.push([t.exitT, cap * S.eq[i]])); d.push([x1, cap * S.mult]); } else d.push([x1, cap]); return d; };
    const a = line(W.trades, S1), b = line(fixT, S0), lab = { color: css('--muted'), fontSize: 11 };
    let lo = Infinity, hi = 0;
    for (const p of a.concat(b)) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
    const log = V.log && lo > 0;
    const tag = (pt, text, color, bold) => ({ type: 'scatter', data: [pt], symbolSize: 6, silent: true, z: 6, itemStyle: { color },
      label: { show: wide, position: 'right', distance: 6, formatter: text, color, fontSize: 11, fontWeight: bold ? 700 : 400 }, labelLayout: { moveOverlap: 'shiftY' } });
    // 구간마다 번갈아 옅은 띠, 위에는 그 구간에 쓴 값
    const areas = rows.map((r, i) => [{ xAxis: r.st.s * DAY, itemStyle: { color: i % 2 ? 'rgba(34,35,32,.045)' : 'rgba(34,35,32,0)' },
      label: { show: wide && V.lstep !== 'q', position: 'insideTop', formatter: r.g ? r.g.k.toFixed(1) + ' · ' + (r.g.N || '없음') : '쉼', color: css('--muted'), fontSize: 10 } }, { xAxis: r.st.e * DAY }]);
    c.setOption({
      animation: false,
      grid: { left: 66, right: wide ? 104 : 16, top: 12, bottom: 28 },
      tooltip: Object.assign(TIP(), { trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: css('--line-2') } },
        formatter: ps => { const p = ps.filter(q => q.seriesType === 'line'); return p.length ? ymd(p[0].value[0]) + p.map(q => '<br>' + q.seriesName + ' ' + nf(q.value[1]) + ' USDT').join('') : ''; } }),
      xAxis: Object.assign(AX(), { type: 'time', min: x0, max: x1, splitLine: { show: false }, axisLabel: Object.assign({ formatter: TIME, hideOverlap: true }, lab) }),
      yAxis: Object.assign(AX(), log ? { type: 'log', logBase: 10, min: lo / 1.12, max: hi * 1.12 } : { type: 'value', scale: true },
                           { axisLabel: Object.assign({ formatter: v => nf(v), showMinLabel: !log, showMaxLabel: !log }, lab) }),
      series: [
        { name: '그때그때 고른 값', type: 'line', step: 'end', data: a, showSymbol: false, z: 4, lineStyle: { color: css('--ink'), width: 1.8 }, markArea: { silent: true, data: areas } },
        { name: '지금 화면 값 고정', type: 'line', step: 'end', data: b, showSymbol: false, z: 3, lineStyle: { color: GHOST, width: 1.4, type: [5, 4] } },
        tag(a[a.length - 1], '고른 값 ' + nf(a[a.length - 1][1]), css('--ink'), true),
        tag(b[b.length - 1], '고정 ' + nf(b[b.length - 1][1]), css('--muted'), false),
      ],
    }, true);
  }

  // 한 구간을 고른 과정: 왼쪽은 고를 때 본 점수, 오른쪽은 그 뒤 실제로 나온 점수
  function learnDetail() {
    const { rows, met, cands } = LW, r = rows[lsel], st = r.st;
    $('l-prev').disabled = lsel <= 0; $('l-next').disabled = lsel >= rows.length - 1;
    $('l-dtitle').textContent = `기준일 ${ds(st.s)}`;
    const order = st.grid.map((g, i) => i).filter(i => st.grid[i].test.n && Number.isFinite(st.grid[i].test[met])).sort((x, y) => st.grid[y].test[met] - st.grid[x].test[met]);
    const rank = order.indexOf(st.pick) + 1, top = order.length ? st.grid[order[0]] : null;
    $('l-dtext').innerHTML = `<b>①</b> ${ds(st.a)} ~ ${ds(st.b - 1)} (${nf(st.b - st.a)}일) 자료로 후보 ${cands.length}가지를 모두 계산합니다. ` +
      `<b>②</b> ${LNAME[met]}이 가장 높은 칸을 고릅니다 → <b>${r.g ? knText(r.g) : '0을 넘는 칸이 없어 쉼'}</b>. ` +
      `<b>③</b> ${ds(st.s)} ~ ${ds(st.e - 1)}에는 그 값으로만 거래합니다.` +
      (r.g && rank ? ` 나중에 보니 고른 칸은 이 기간에 ${order.length}가지 가운데 <b>${rank}번째</b>였고, 가장 좋았던 칸은 ${knText(top)}입니다.` : '');
    const table = part => {
      let max = 0;
      for (const g of st.grid) { const v = g[part][met]; if (g[part].n && Number.isFinite(v)) max = Math.max(max, Math.abs(v)); }
      const cell = (g, i) => {
        const s = g[part];
        if (!s.n) return '<td class="num">-</td>';
        const few = part === 'train' && s.n < MINN, cls = (i === st.pick ? ' cur' : '') + (part === 'test' && order[0] === i ? ' best' : '');
        return `<td class="num${cls}" style="background:${few || !max ? 'transparent' : tint(s[met] / max)}" title="k ${g.k} · ${g.N ? g.N + '일 추세' : '추세 없음'} · ${nf(s.n)}건 · 거래당 ${pc(s.mean, 3)}">` +
          `${few ? '거래 부족' : scoreText(met, s)}<small>${nf(s.n)}건</small></td>`;
      };
      let html = '<table class="data sweep lt"><thead><tr><th>k</th>' + NS.map(N => `<th class="num">${N ? N + '일' : '추세 없음'}</th>`).join('') + '</tr></thead><tbody>';
      KS.forEach((k, a) => { html += `<tr><td>× ${k.toFixed(1)}</td>` + NS.map((N, b) => cell(st.grid[a * NS.length + b], a * NS.length + b)).join('') + '</tr>'; });
      return html + '</tbody></table>';
    };
    $('l-train-h').textContent = `고를 때 본 점수 · ${ds(st.a)} ~ ${ds(st.b - 1)}`;
    $('l-test-h').textContent = `그 뒤 실제 · ${ds(st.s)} ~ ${ds(st.e - 1)}`;
    $('l-train').innerHTML = table('train');
    $('l-test').innerHTML = table('test');
    $('l-dnote').textContent = `칸의 숫자는 ${LNAME[met]}, 작은 글씨는 거래 수입니다. 테두리 = 고른 칸, 점선 테두리 = 나중에 보니 가장 좋았던 칸. 거래가 ${MINN}건이 안 되는 칸은 고르지 않습니다.`;
  }

  function learnTable() {
    const { rows, met } = LW;
    const body = rows.map((r, i) => {
      const st = r.st, g = r.g;
      return `<tr data-i="${i}"${i === lsel ? ' class="pick"' : ''}><td>${ds(st.s)}</td><td>${ds(st.a)} ~ ${ds(st.b - 1)}</td><td>${g ? knText(g) : '쉼'}</td>` +
        `<td class="num">${g ? nf(g.train.n) : '-'}</td><td class="num">${g ? scoreText(met, g.train) : '-'}</td>` +
        `<td>${ds(st.s)} ~ ${ds(st.e - 1)}</td><td class="num">${g ? nf(g.test.n) : '0'}</td>` +
        `<td class="num ${g && g.test.n ? ud(g.test.mean) : ''}">${g && g.test.n ? pc(g.test.mean, 3) : '-'}</td>` +
        `<td class="num ${g ? ud(r.gr) : ''}">${g ? pc(r.gr, 1) : '-'}</td><td class="num ${ud(r.fgr)}">${pc(r.fgr, 1)}</td></tr>`;
    }).join('');
    $('l-table').innerHTML = '<table class="data trades"><thead><tr><th>기준일</th><th>고를 때 본 자료</th><th>고른 값</th><th class="num">그때 거래</th>' +
      `<th class="num">그때 ${LNAME[met]}</th><th>거래한 기간</th><th class="num">거래</th><th class="num">거래당</th><th class="num">자산</th><th class="num">고정이었다면</th></tr></thead><tbody>${body}</tbody></table>`;
  }
  function learnPick(i) {
    if (!LW || !(i >= 0) || i >= LW.rows.length) return;
    lsel = i;
    learnSteps(); learnDetail(); learnTable();
  }

  // ---- 계산 방법: 들어간 자료 → 학습 → 검증 → 결과. 단계마다 쓴 자료를 파일로 내려받는다 ----
  const SEEN = E.dayOf('2026-12-10');   // 기록 중인 규칙(k 0.5 · 50일)을 고를 때 본 마지막 날
  const STATUS = { trade: '거래', noTouch: '기준가에 안 닿음', both: '양쪽 다 닿아 쉼', noData: '자료 모자람', filtered: '조건으로 쉼' };
  const STEPNAME = { y: '해마다', h: '반년마다', q: '분기마다' };
  let FUND = [], RAW = null;
  const utc = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  const kst = ms => utc(ms + KST);
  const ymdU = ms => new Date(ms).toISOString().slice(0, 10);
  const num = (x, d) => Number.isFinite(x) ? String(+x.toFixed(d)) : '';
  const srcName = m => m.key === 'spot' ? '현물' : '선물';

  // 받은 15분봉이 몇 개이고 사이에 빠진 봉이 몇 개인지
  function rawInfo() {
    const one = m => {
      let have = 0, a = -1, b = -1;
      for (let i = 0; i < m.n; i++) if (!isNaN(m.c[i])) { have++; if (a < 0) a = i; b = i; }
      return { have, miss: b - a + 1 - have, a: m.t0 + a * BAR, b: m.t0 + b * BAR };
    };
    RAW = { spot: M.spot ? one(M.spot) : null, fut: one(M.fut) };
  }

  const BAR_HEAD = '시각_UTC,시각_한국,시가,고가,저가,종가,거래량_BTC';
  function barRows(m) {
    const out = [];
    for (let i = 0; i < m.n; i++) {
      if (isNaN(m.c[i])) continue;
      const t = m.t0 + i * BAR;
      out.push(utc(t) + ',' + kst(t) + ',' + m.o[i] + ',' + m.h[i] + ',' + m.l[i] + ',' + m.c[i] + ',' + (m.v ? +m.v[i].toFixed(3) : ''));
    }
    return out;
  }
  function dailyRows() {
    const out = [];
    for (let D = M.cday0; D < M.dayEnd; D++) {
      const m = D < E.SWITCH ? M.spot : M.fut, d = m ? D - m.day0 : -1;
      if (!m || d < 0 || d >= m.nd || isNaN(m.od[d])) continue;
      out.push([ds(D), srcName(m), m.od[d], m.hd[d], m.ld[d], m.cd[d], num((m.hd[d] - m.ld[d]) / m.od[d] * 100, 3), m.complete[d] ? '예' : '아니오'].join(','));
    }
    return out;
  }
  const TRADE_HEAD = '날짜,가격출처,방향,들어간시각_한국,기준가,진입가,나온시각_한국,청산가,나온까닭,어제변동폭_%,펀딩_%,순손익_%,자산배수';
  const tradeRow = (t, eq) => [ds(t.D), t.src === 'spot' ? '현물' : '선물', SIDE[t.side], kst(t.entryT), num(t.px, 2), num(t.entry, 2), kst(t.exitT), num(t.exitPx, 2), WHY[t.why],
    num(t.range * 100, 3), t.why === 'liq' ? '' : num(-t.side * t.fs * 100, 4), num(t.pnl * 100, 4), num(eq, 6)].join(',');

  const FILES = {
    spot: () => ({ name: `btcusdt_spot_15m_${ymdU(RAW.spot.a)}_${ymdU(RAW.spot.b)}.csv`, head: BAR_HEAD, rows: barRows(M.spot) }),
    fut: () => ({ name: `btcusdt_futures_15m_${ymdU(RAW.fut.a)}_${ymdU(RAW.fut.b)}.csv`, head: BAR_HEAD, rows: barRows(M.fut) }),
    fund: () => ({ name: `btcusdt_funding_${ymdU(FUND[0][0])}_${ymdU(FUND[FUND.length - 1][0])}.csv`, head: '시각_UTC,시각_한국,펀딩비_%',
                   rows: FUND.map(x => utc(x[0]) + ',' + kst(x[0]) + ',' + num(x[1] * 100, 6)) }),
    daily: () => ({ name: `btcusdt_daily_${ds(M.cday0)}_${ds(M.dayEnd - 1)}.csv`, head: '날짜,가격출처,시가,고가,저가,종가,변동폭_%,15분봉_다_있음', rows: dailyRows() }),
    scores: () => {
      const rows = [];
      const add = (st, kind) => st.grid.forEach((g, i) => rows.push([kind, ds(st.s), ds(st.a), ds(st.b - 1), g.k, g.N, g.train.n, num(g.train.mean * 100, 4), num(g.train.t, 3),
        i === st.pick ? '고름' : '', ds(st.s), ds(st.e - 1), g.test.n, num(g.test.mean * 100, 4), num(g.test.t, 3)].join(',')));
      LW.W.steps.forEach(st => add(st, '구간마다'));
      if (LW.end > HOLD) add(LW.H, '2026년 따로');
      return { name: 'learn_scores.csv', rows,
               head: '종류,기준일,학습시작,학습끝,k,큰추세_일,학습_거래수,학습_거래당_%,학습_t값,고름,검증시작,검증끝,검증_거래수,검증_거래당_%,검증_t값' };
    },
    vsteps: () => ({ name: 'validation_steps.csv',
      head: '기준일,학습시작,학습끝,고른_k,고른_큰추세_일,학습_거래수,학습_t값,검증시작,검증끝,검증_거래수,검증_거래당_%,검증_자산변화_%,화면값_고정이었다면_%',
      rows: LW.rows.map(r => {
        const st = r.st, g = r.g;
        return [ds(st.s), ds(st.a), ds(st.b - 1), g ? g.k : '쉼', g ? g.N : '', g ? g.train.n : '', g ? num(g.train.t, 3) : '', ds(st.s), ds(st.e - 1), g ? g.test.n : 0,
                g && g.test.n ? num(g.test.mean * 100, 4) : '', num(r.gr * 100, 2), num(r.fgr * 100, 2)].join(',');
      }) }),
    vtrades: () => {
      const { W, cands, S1 } = LW, rows = [];
      let n = 0;
      for (const st of W.steps) {
        if (st.pick < 0) continue;
        const c = cands[st.pick], g = st.grid[st.pick].test;
        for (let i = g.i; i < g.j; i++) rows.push(tradeRow(c.trades[i], S1 ? S1.eq[n++] : NaN) + ',' + c.k + ',' + c.N + ',' + ds(st.s));
      }
      return { name: `validation_trades_${ds(FIRST)}_${ds(LW.end - 1)}.csv`, head: TRADE_HEAD + ',쓴_k,쓴_큰추세_일,기준일', rows };
    },
    trades: () => ({ name: R.first === null ? 'backtest_trades.csv' : `backtest_trades_${ds(R.first)}_${ds(R.last)}.csv`, head: TRADE_HEAD,
                     rows: S ? R.trades.map((t, i) => tradeRow(t, S.eq[i])) : [] }),
    days: () => {
      const tr = P.N ? E.trend(M, P.N) : null, rows = [];
      if (R.first !== null) for (let D = R.first; D <= R.last; D++) {
        const x = E.look(M, P, D, tr), t = x && x.trade;
        if (!x) continue;
        rows.push([ds(D), srcName(x.m), STATUS[x.status], num(x.up, 2), num(x.dn, 2), num(x.range * 100, 3), x.trend === 1 ? '위' : x.trend === -1 ? '아래' : '',
                   x.allowUp && x.allowDn ? '롱·숏' : x.allowUp ? '롱' : x.allowDn ? '숏' : '', t ? SIDE[t.side] : '', t ? num(t.pnl * 100, 4) : ''].join(','));
      }
      return { name: R.first === null ? 'backtest_days.csv' : `backtest_days_${ds(R.first)}_${ds(R.last)}.csv`,
               head: '날짜,가격출처,결과,롱기준가,숏기준가,어제변동폭_%,큰추세,본_쪽,거래방향,순손익_%', rows };
    },
    settings: () => ({ name: 'settings.json', type: 'application/json', text: JSON.stringify({
      만든_시각_한국: kst(Date.now()), 받은_시세_끝_한국: kst(dataEnd), 화면_설정: V, 계산한_기간: R.first === null ? null : [ds(R.first), ds(R.last)], 기록_중인_규칙: RULE,
      학습_과정: { 다시_고르는_때: STEPNAME[V.lstep], 보는_자료: +V.lwin ? '최근 ' + V.lwin + '년' : '그날까지 전부', 고르는_기준: LNAME[V.lmet], 후보_k: KS, 후보_큰추세_일: NS,
                  최소_거래수: MINN, 학습_시작: ds(START), 첫_검증일: ds(FIRST), 따로_떼어_둔_해_시작: ds(HOLD) } }, null, 2) }),
  };

  // 파일은 이 브라우저 안에서 만들어 바로 저장한다 (어디로도 보내지 않음)
  function download(key, btn) {
    if (!M || !LW || !FILES[key]) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '만드는 중';
    setTimeout(() => {
      try {
        const f = FILES[key](), parts = f.text != null ? [f.text] : ['﻿' + f.head + '\n'];
        if (f.rows) for (let i = 0; i < f.rows.length; i += 20000) parts.push(f.rows.slice(i, i + 20000).join('\n') + '\n');
        const url = URL.createObjectURL(new Blob(parts, { type: f.type || 'text/csv;charset=utf-8' })), a = document.createElement('a');
        a.href = url; a.download = f.name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      } finally { btn.disabled = false; btn.textContent = label; }
    }, 30);
  }

  const dl = (key, text) => `<button class="dl" data-f="${key}">${text}</button>`;
  function flowDraw() {
    if (!M || !LW || !RAW) return;
    const { W, H, B, met, S1, f, end, cands } = LW, steps = W.steps, A = M.cday0, Z = end;
    const pos = D => (Math.max(A, Math.min(Z, D)) - A) / (Z - A) * 100;
    const seg = (cls, a, b, text) => b > a ? `<i class="${cls}" style="left:${pos(a).toFixed(2)}%;width:${(pos(b) - pos(a)).toFixed(2)}%" title="${ds(a)} ~ ${ds(b - 1)}">${text}</i>` : '';
    const lane = (no, name, bars) => `<div class="fl"><span class="fn"><b>${no}</b>${name}</span><span class="fb">${bars}</span></div>`;
    const trA = steps.length ? Math.min(...steps.map(s => s.a)) : START, trB = steps.length ? steps[steps.length - 1].b : START;
    let yrs = '';
    for (let y = 2018; E.dayOf(y + '-01-01') < Z; y++) if (E.dayOf(y + '-01-01') >= A) yrs += `<span style="left:${pos(E.dayOf(y + '-01-01')).toFixed(2)}%">${y}</span>`;
    $('f-lanes').innerHTML =
      lane(1, '받은 자료', (M.spot ? seg('sp', A, E.SWITCH, '현물 15분봉') : '') + seg('fu', Math.max(A, E.SWITCH), Z, '선물 15분봉 · 펀딩비')) +
      lane(2, '값을 고를 때 본 자료', seg('tr', trA, trB, '학습')) +
      lane(3, '값을 시험한 자료', seg('te', FIRST, Math.min(HOLD, Z), '검증 · ' + STEPNAME[V.lstep]) + seg('ho', HOLD, Z, '2026')) +
      lane(4, '화면 결과의 기간', R.first !== null ? seg('bt', R.first, R.last + 1, '백테스트') : '') +
      `<div class="fl yr"><span class="fn"></span><span class="fb">${yrs}</span></div>`;

    const row = (...c) => '<tr>' + c.map((x, i) => i === c.length - 1 ? `<td class="dlc">${x}</td>` : `<td>${x}</td>`).join('') + '</tr>';
    const tbl = (head, body) => '<table class="data src"><thead><tr>' + head.map(h => `<th>${h}</th>`).join('') + `</tr></thead><tbody>${body}</tbody></table>`;
    const rng = (a, b) => `<span class="nb">${a} ~ ${b}</span>`;
    const cnt = x => nf(x.have) + '개' + (x.miss ? `<small>사이에 빠진 봉 ${nf(x.miss)}개</small>` : '');

    // ① 들어간 자료
    $('f1').innerHTML = tbl(['자료', '받는 곳', '기간', '개수', '어디에 쓰나', '파일'],
      (RAW.spot ? row('현물 BTCUSDT 15분봉', '<code>api.binance.com<wbr>/api/v3/klines</code>', rng(ymdU(RAW.spot.a), ymdU(RAW.spot.b)), cnt(RAW.spot),
        '2019-09-30까지의 거래와 큰 추세 평균<small>선물이 없던 때라 현물로 대신함 · 펀딩 없음</small>', dl('spot', 'CSV 받기')) : '') +
      row('선물 BTCUSDT 무기한 15분봉', '<code>fapi.binance.com<wbr>/fapi/v1/klines</code>', rng(ymdU(RAW.fut.a), ymdU(RAW.fut.b)), cnt(RAW.fut),
        '2019-10-01부터의 거래<small>차트의 1시간 · 4시간 · 1일 봉도 이것을 묶어 만듦</small>', dl('fut', 'CSV 받기')) +
      (FUND.length ? row('펀딩비', '<code>fapi.binance.com<wbr>/fapi/v1/fundingRate</code>', rng(ymdU(FUND[0][0]), ymdU(FUND[FUND.length - 1][0])), nf(FUND.length) + '건<small>8시간마다 한 번</small>',
        '선물을 들고 있는 동안 내거나 받는 비용', dl('fund', 'CSV 받기')) : '') +
      row('하루 단위로 묶은 값', '위 15분봉에서 계산', rng(ds(M.cday0), ds(M.dayEnd - 1)), nf(M.dayEnd - M.cday0) + '일<small>하루 = 한국 오전 9시부터</small>',
        '기준가(어제 고가 − 저가)와 큰 추세<small>그날이나 전날에 봉이 빠졌으면 거래하지 않음</small>', dl('daily', 'CSV 받기')));

    // ② 학습
    const lastPick = steps.length && steps[steps.length - 1].pick >= 0 ? knText(steps[steps.length - 1].grid[steps[steps.length - 1].pick]) : '쉼';
    $('f2-text').innerHTML = '신경망이나 트리 같은 <b>학습시킨 모델이 아니라 정해진 계산식</b>입니다. 자료에서 정하는 것은 값 두 개뿐이고, 그 값을 고른 방식이 두 가지입니다.';
    $('f2').innerHTML = tbl(['방식', '고를 때 본 자료', '고르는 법', '고른 값', '검증 자료', '파일'],
      row('결과 탭의 값<small>기록 중인 규칙</small>', rng(ds(START), ds(SEEN)) + `<small>${nf(SEEN - START + 1)}일 전부</small>`, '여러 값을 넣어 보고 성적이 좋은 것을 고름',
        knText(RULE, 2), '<b class="down">따로 없음</b><small>고른 자료와 성적을 낸 자료가 같음</small>', '') +
      row('학습 과정 탭<small>그날까지의 자료로만</small>', `기준일 전날까지<small>${+V.lwin ? '최근 ' + V.lwin + '년' : ds(START) + '부터 전부'} · ${STEPNAME[V.lstep]} ${nf(steps.length)}번 다시 고름</small>`,
        `후보 ${cands.length}가지를 모두 계산해 ${LNAME[met]}이 가장 높은 값<small>거래 ${MINN}건 미만인 후보는 제외 · 가장 높아도 0 이하이면 쉼</small>`,
        `구간마다 다름<small>지금 구간: ${lastPick}</small>`, '<b class="up">다음 구간</b><small>③에 있음</small>', dl('scores', '점수표 받기')));
    $('f2-note').textContent = `점수표는 기준일 ${nf(steps.length)}번 × 후보 ${cands.length}가지에 2026년을 따로 뺀 한 번을 더한 ${nf((steps.length + (end > HOLD ? 1 : 0)) * cands.length)}줄입니다. ` +
      '줄마다 학습 구간의 거래 수 · 거래당 순수익 · t값과, 그 뒤 검증 구간의 같은 숫자가 있습니다. 방향 · 보유 시간 · 손절 · 레버리지 · 비용은 학습하지 않고 왼쪽 설정을 그대로 씁니다.';

    // ③ 검증
    const hg = end > HOLD && H.pick >= 0 ? H.grid[H.pick] : null, hgr = hg ? growth(cands[H.pick].trades, hg.test.i, hg.test.j, f) - 1 : 0;
    const pap = paper && paper.r.first !== null ? paper : null;
    $('f3').innerHTML = tbl(['검증', '값을 고른 자료', '시험한 자료', '거래', '결과', '파일'],
      row(`구간마다<small>${STEPNAME[V.lstep]} 다시 골라 다음 구간에 적용</small>`, '기준일 전날까지', rng(ds(FIRST), ds(end - 1)) + `<small>${nf(steps.length)}구간</small>`, nf(S1 ? S1.n : 0) + '건',
        S1 ? `<b class="${ud(S1.mult - 1)}">자산 ×${S1.mult.toFixed(2)}</b><small>거래당 ${pc(S1.mean, 3)} · t ${Number.isFinite(S1.t) ? S1.t.toFixed(2) : '-'} · 최대 낙폭 ${pc(S1.mdd, 0)}</small>` : '모든 구간을 쉼',
        dl('vsteps', '구간 요약') + dl('vtrades', '거래 목록')) +
      (end > HOLD ? row('2026년 따로<small>한 해를 통째로 빼 둠</small>', rng(ds(H.a), ds(H.b - 1)), rng(ds(H.s), ds(H.e - 1)), hg ? nf(hg.test.n) + '건' : '쉼',
        hg ? `<b class="${ud(hgr)}">자산 ${pc(hgr, 1)}</b><small>${knText(hg)} · 거래당 ${pc(hg.test.mean, 3)}</small>` : `${LNAME[met]}이 0을 넘는 후보가 없음`, '') : '') +
      row('가상 매매 기록<small>규칙을 고정한 뒤의 자료</small>', rng(ds(START), ds(SEEN)) + `<small>${knText(RULE, 2)}로 고정</small>`, rng(ds(PAPER), pap ? ds(pap.r.last) : '') + `<small>${pap ? nf(pap.r.cnt.days) + '일째' : '아직 계산할 날 없음'}</small>`,
        nf(pap && pap.s ? pap.s.n : 0) + '건', pap && pap.s ? `<b class="${ud(pap.s.mult - 1)}">자산 ${pc(pap.s.mult - 1, 1)}</b>` : '-', '') +
      row('계산이 맞는지<small>검산</small>', '-', '파이썬 백테스트와 대조<small>58가지 경우 · 거래 26,648건</small>', '', '날짜 · 방향 · 가격 · 손익이 모두 같음<small>2026-12-11 확인</small>', ''));

    // ④ 백테스트 결과
    let r1;
    if (R.first === null) r1 = row('결과 탭<small>지금 화면</small>', knText(B, 2), '고른 기간에 계산할 날이 없습니다', '', '', '');
    else {
      const tot = R.last - R.first + 1, ov = Math.max(0, Math.min(R.last, SEEN) - R.first + 1);
      const price = R.last < E.SWITCH ? '현물' : R.first < E.SWITCH ? '2019-09-30까지 현물, 그 뒤 선물' : '선물';
      r1 = row('결과 탭<small>지금 화면</small>', `${knText(B, 2)}<small>${DIR[V.dir]} · ${valText('lev', V.lev)} · 증거금 ${valText('ratio', V.ratio)}</small>`,
        rng(ds(R.first), ds(R.last)) + `<small>15분봉 하루 96개 · ${price}</small>`, `${nf(R.cnt.days)}일<small>거래 ${nf(S ? S.n : 0)}건</small>`,
        ov ? `<b class="down">${nf(ov)}일 겹침 (${ov === tot ? '100' : Math.min(99.9, ov / tot * 100).toFixed(1)}%)</b><small>값을 고를 때 이미 본 자료</small>` : '<b class="up">겹치지 않음</b><small>처음 보는 자료</small>',
        dl('trades', '매매 일지') + dl('days', '하루씩 판정'));
    }
    $('f4').innerHTML = tbl(['결과', '쓴 값', '쓴 자료', '날 수', '학습 자료와 겹침', '파일'], r1 +
      row('학습 과정 탭<small>구간마다 고른 값</small>', '구간마다 다름', rng(ds(FIRST), ds(end - 1)) + `<small>③의 검증 자료와 같음</small>`, `${nf(end - FIRST)}일<small>거래 ${nf(S1 ? S1.n : 0)}건</small>`,
        '<b class="up">겹치지 않음</b><small>구간마다 그 전 자료로만 고름</small>', dl('vtrades', '거래 목록')));
    $('f4-note').innerHTML = '매매 일지에는 거래마다 날짜 · 방향 · 기준가 · 진입가 · 청산가 · 나온 까닭 · 펀딩 · 순손익 · 자산 배수가 있고, 하루씩 판정에는 거래하지 않은 날까지 그날의 기준가와 쉰 까닭이 있습니다. 순손익은 레버리지 전 비율입니다. ' +
      '같은 계산을 다시 하려면 설정 파일도 함께 두세요. ' + dl('settings', '설정 파일 받기');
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
      FUND = D.fund || [];
      rawInfo();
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
    if (id === 'metric') { store(); sweepGrid(); }
    else if (id === 'iv') { store(); if (M) drawK('pick'); }
    else if (id[0] === 'l') { store(); if (M) learn(); }
    else changed();
  }));
  $('funding').addEventListener('change', () => { V.funding = $('funding').checked; changed(); });
  $('logscale').addEventListener('change', () => { V.log = $('logscale').checked; store(); drawEquity(); if (LW) learnEq(); });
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
  $('k-last').addEventListener('click', () => { if (M) choose(M.dayEnd - 1, true); });
  $('k-in').addEventListener('click', () => { if (M) kZoom(1 / 1.6); });
  $('k-out').addEventListener('click', () => { if (M) kZoom(1.6); });
  $('k-date').addEventListener('change', () => {
    const D = E.dayOf($('k-date').value);
    if (M && Number.isFinite(D)) choose(Math.max(Math.ceil(kT0() / DAY), Math.min(M.dayEnd - 1, D)), true);
  });
  $('l-steps').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) learnPick(+b.dataset.i); });
  $('l-table').addEventListener('click', e => { const b = e.target.closest('tr[data-i]'); if (b) learnPick(+b.dataset.i); });
  $('l-prev').addEventListener('click', () => learnPick(lsel - 1));
  $('l-next').addEventListener('click', () => learnPick(lsel + 1));
  $('how').addEventListener('click', e => { const b = e.target.closest('button.dl'); if (b && !b.disabled) download(b.dataset.f, b); });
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
