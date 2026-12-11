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

  function params() {
    let from, to = Infinity;
    if (V.period === 'custom') { from = E.dayOf(V.from); if (V.to) to = E.dayOf(V.to) + 1; }
    else if (V.period === 'y1') from = (M ? M.dayEnd - 1 : Math.floor(Date.now() / DAY)) - 365;
    else { const p = PERIODS[V.period] || PERIODS.all; from = E.dayOf(p[0]); if (p[1]) to = E.dayOf(p[1]) + 1; }
    if (!Number.isFinite(from)) from = E.dayOf('2018-04-01');
    if (Number.isNaN(to)) to = Infinity;
    return { from, to, k: V.k, N: V.N, dir: V.dir, minRange: V.minRange / 100, hold: V.hold >= 24 ? 0 : V.hold,
             sl: V.sl / 100, tp: V.tp / 100, lev: V.lev, ratio: V.ratio / 100, fee: V.fee / 100, slip: V.slip / 100, funding: V.funding };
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
  let M = null, P = null, R = null, S = null, rb = NaN, sel = null, page = 0, busy = false, timer = 0;
  const charts = {};
  const chart = id => typeof echarts === 'undefined' ? null : (charts[id] || (charts[id] = echarts.init($(id))));
  const AX = () => ({ axisLine: { lineStyle: { color: css('--line-2') } }, axisTick: { show: false },
                      axisLabel: { color: css('--muted'), fontSize: 11 }, splitLine: { lineStyle: { color: css('--line') } } });
  const TIP = () => ({ backgroundColor: '#fff', borderColor: css('--line-2'), borderWidth: 1, padding: [8, 10],
                       textStyle: { color: css('--ink'), fontSize: 12 }, extraCssText: 'box-shadow:0 4px 14px rgba(0,0,0,.08);border-radius:6px' });
  const TIME = { year: '{yyyy}', month: '{M}월', day: '{M}/{d}', hour: '{HH}:{mm}', minute: '{HH}:{mm}' };

  function changed() { store(); clearTimeout(timer); timer = setTimeout(render, 90); }

  function render() {
    if (!M) return;
    P = params();
    R = E.run(M, P, { alt: true });
    S = E.summarize(R.trades, P);
    rb = S && S.n > 1 ? E.randomBeat(R.trades, 2000, 20261211) : NaN;
    page = 0;
    if (sel === null || R.first === null || sel < R.first || sel > R.last) sel = R.trades.length ? R.trades[R.trades.length - 1].D : R.last;
    heroResult(); infoCard(); todayCard(); kpis(); drawEquity(); yearsTable(); monthsTable(); drawPrice(); drawDay(); tradesTable();
    setTimeout(sweepGrid, 0);
  }

  function heroResult() {
    const cap = V.capital;
    $('hero-result').innerHTML = S
      ? `지금 설정이면 ${ds(R.first)}부터 <b>${nf(cap)} → ${nf(cap * S.mult)} USDT</b>, 가장 크게 빠졌을 때 <b>${pc(S.mdd, 0)}</b>입니다.`
      : '고른 기간에는 끝난 거래가 없습니다.';
  }

  function infoCard() {
    const c = R.cnt;
    if (R.first === null) {
      $('info').innerHTML = V.period === 'paper' && Date.now() < (PAPER + 1) * DAY
        ? `<p>가상 매매 기록은 ${ds(PAPER)} 오전 9시에 시작해 아직 계산할 날이 없습니다.</p>`
        : '<p>고른 기간에 시세 자료가 없습니다. 기간을 다시 골라 주세요.</p>';
      return;
    }
    const price = R.last < E.SWITCH ? '현물 (펀딩 없음)' : R.first < E.SWITCH ? '2019-09-30까지 현물(펀딩 없음), 그 뒤 선물' : '선물 BTCUSDT 무기한';
    $('info').innerHTML = `<p><b>기간</b> ${ds(R.first)} ~ ${ds(R.last)} · ${nf(c.days)}일 (하루는 한국 오전 9시부터) · <b>가격</b> ${price}</p>
      <p class="sub">거래한 날 ${nf(c.trade)} · 기준가에 안 닿은 날 ${nf(c.noTouch)} · 같은 15분에 양쪽 다 닿아 쉰 날 ${nf(c.both)}` +
      (c.filtered ? ` · 조건으로 쉰 날 ${nf(c.filtered)}` : '') + (c.noData ? ` · 자료가 모자라 쉰 날 ${nf(c.noData)}` : '') + '</p>';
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

  const kpi = (k, v, unit, s, cls = '') => `<div class="kpi ${cls}"><div class="k">${k}</div><div class="v">${v}${unit ? `<small>${unit}</small>` : ''}</div><div class="s">${s}</div></div>`;
  function kpis() {
    if (!S) {
      const paper = V.period === 'paper';
      $('kpis').innerHTML = kpi('거래', '0', '건', paper && Date.now() < PAPER * DAY
        ? `가상 매매 기록은 ${ds(PAPER)} 오전 9시에 시작합니다. 첫 결과는 ${ds(PAPER + 1)} 오전 9시 뒤에 나옵니다.`
        : paper ? '가상 매매 기록 기간에 아직 끝난 거래가 없습니다. 거래는 들어간 다음 날 오전 9시에 끝납니다.'
        : '이 기간·설정으로는 끝난 거래가 없습니다.', 'wide');
      return;
    }
    const cap = V.capital, why = Object.keys(S.why).map(k => WHY[k] + ' ' + nf(S.why[k])).join(' · ');
    $('kpis').innerHTML = [
      kpi('최종 자산', nf(cap * S.mult), 'USDT', `시작 ${nf(cap)} → ×${S.mult.toFixed(2)}` + (S.ruined ? ' · 중간에 자산이 0이 됨' : ''), S.mult >= 1 ? 'good' : 'bad'),
      kpi('거래', nf(S.n), '건', `이긴 거래 ${pc(S.win, 0, false)} · 이길 때 평균 ${pc(S.avgWin)} · 질 때 ${pc(S.avgLoss)}`),
      kpi('거래당 순수익', pc(S.mean, 3), '', `수수료·펀딩비 뺀 값, 레버리지 전 · t ${Number.isFinite(S.t) ? S.t.toFixed(2) : '-'} (2를 넘으면 운으로 보기 어려움)`, S.mean > 0 ? 'good' : 'bad'),
      kpi('최대 낙폭', pc(S.mdd, 1), '', '가장 높았던 자산에서 가장 크게 빠진 비율'),
      kpi('방향만 무작위로 하면', Number.isFinite(rb) ? Math.round(rb * 100) + '%' : '-', '', '같은 날·같은 시각에 방향만 무작위로 2,000번 해 본 것보다 나은 비율'),
      kpi('강제청산', nf(S.why.liq || 0), '회', '나온 까닭: ' + why, S.why.liq ? 'bad' : ''),
    ].join('');
  }

  function drawEquity() {
    const c = chart('eq');
    if (!c) return;
    if (!S) { c.clear(); return; }
    const cap = V.capital, x0 = R.first * DAY, x1 = (R.last + 1) * DAY;
    const eq = [[x0, cap]], dd = [[x0, 0]];
    R.trades.forEach((t, i) => { eq.push([t.exitT, cap * S.eq[i]]); dd.push([t.exitT, S.dd[i] * 100]); });
    eq.push([x1, cap * S.mult]);
    dd.push([x1, S.dd[S.n - 1] * 100]);
    const log = V.log && !S.ruined, lab = { color: css('--muted'), fontSize: 11 };
    c.setOption({
      animation: false,
      grid: [{ left: 66, right: 16, top: 12, bottom: '33%' }, { left: 66, right: 16, top: '72%', bottom: 26 }],
      tooltip: Object.assign(TIP(), { trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: css('--line-2') } },
        formatter: ps => {
          const e = ps.find(p => p.seriesIndex === 0), d = ps.find(p => p.seriesIndex === 1);
          return ymd(ps[0].value[0]) + (e ? '<br>자산 ' + nf(e.value[1]) + ' USDT' : '') + (d ? '<br>고점 대비 ' + d.value[1].toFixed(1) + '%' : '');
        } }),
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      xAxis: [Object.assign(AX(), { type: 'time', gridIndex: 0, min: x0, max: x1, axisLabel: { show: false }, splitLine: { show: false } }),
              Object.assign(AX(), { type: 'time', gridIndex: 1, min: x0, max: x1, splitLine: { show: false }, axisLabel: Object.assign({ formatter: TIME, hideOverlap: true }, lab) })],
      yAxis: [Object.assign(AX(), { type: log ? 'log' : 'value', logBase: 10, gridIndex: 0, scale: !log, axisLabel: Object.assign({ formatter: v => nf(v) }, lab) }),
              Object.assign(AX(), { type: 'value', gridIndex: 1, max: 0, splitNumber: 2, axisLabel: Object.assign({ formatter: v => v + '%' }, lab) })],
      series: [
        { type: 'line', step: 'end', data: eq, showSymbol: false, lineStyle: { color: css('--ink'), width: 1.6 }, areaStyle: log ? null : { color: 'rgba(34,35,32,.06)' } },
        { type: 'line', step: 'end', xAxisIndex: 1, yAxisIndex: 1, data: dd, showSymbol: false, lineStyle: { color: css('--bad'), width: 1 }, areaStyle: { color: 'rgba(192,57,43,.14)' } },
      ],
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
    const z = Math.max(0, 100 - 100 * 150 / Math.max(150, cats.length)), lab = { color: css('--muted'), fontSize: 11 };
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
      dataZoom: [{ type: 'inside', start: z, end: 100 },
                 { type: 'slider', height: 20, bottom: 16, start: z, end: 100, borderColor: css('--line'), fillerColor: 'rgba(34,35,32,.08)',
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
      $('hero-data').textContent = `시세: 선물 15분봉 2019-09-08 ~ ${ymd(end)} ${kt(end, false)}` +
        (D.spot ? ' · 현물 2017-08-17 ~ 2019-10-01' : ' · 현물 자료를 받지 못해 2019-09 이전은 계산하지 않습니다') +
        (inf.stored ? ' · 이 브라우저에 저장해 두고 다음에는 새 봉만 받습니다' : ' · 이 브라우저는 저장을 막아 열 때마다 다시 받습니다') +
        (inf.error ? ` · 시세를 다 받지 못해 받은 데까지로 계산했습니다 (${inf.error}). '최신 시세로 다시 계산'을 누르면 이어서 받습니다` : '');
      render();
    } catch (e) {
      $('badge').textContent = '시세 없음';
      $('info').innerHTML = `<p class="err">바이낸스 시세를 받지 못했습니다 (${esc(e && e.message ? e.message : e)}). 인터넷 연결을 확인하고 '최신 시세로 다시 계산'을 눌러 주세요.</p>`;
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

  // 탭: 지금 보고 있는 곳 표시
  const tabs = [...document.querySelectorAll('.tabs a')];
  let spy = 0;
  addEventListener('scroll', () => {
    if (spy) return;
    spy = requestAnimationFrame(() => {
      spy = 0;
      let on = tabs[0];
      for (const a of tabs) { const s = document.querySelector(a.getAttribute('href')); if (s && s.getBoundingClientRect().top < 150) on = a; }
      tabs.forEach(a => a.classList.toggle('on', a === on));
    });
  }, { passive: true });

  if (typeof echarts === 'undefined') $('eq').innerHTML = '<p class="empty">그래프 도구를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요. 숫자와 표는 그대로 계산합니다.</p>';
  syncUI();
  boot();
})();
