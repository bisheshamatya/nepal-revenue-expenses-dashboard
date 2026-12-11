/* Nepal Budget Tracker: front end. Reads data/budget.json (built daily by scraper/update.py). */
(() => {
  "use strict";

  const MONTHS = ["Shrawan", "Bhadra", "Ashwin", "Kartik", "Mangsir", "Poush", "Magh", "Falgun", "Chaitra", "Baisakh", "Jestha", "Ashadh"];
  // Index of each raw field inside the 7-value arrays
  const F = { tax: 0, nonTax: 1, grants: 2, other: 3, recurrent: 4, capital: 5, financing: 6 };
  const sum = (a, ks) => ks.reduce((s, k) => s + a[F[k]], 0);

  // Every metric the site can show. val/tgt take the 7-value arrays.
  const METRICS = [
    { key: "revenue", label: "Revenue (tax plus non-tax)", ks: ["tax", "nonTax"] },
    { key: "tax", label: "Tax revenue", ks: ["tax"] },
    { key: "nonTax", label: "Non-tax revenue", ks: ["nonTax"] },
    { key: "grants", label: "Grants", ks: ["grants"] },
    { key: "other", label: "Other receipts", ks: ["other"] },
    { key: "receipts", label: "Total receipts", ks: ["tax", "nonTax", "grants", "other"] },
    { key: "expenditure", label: "Total expenditure", ks: ["recurrent", "capital", "financing"] },
    { key: "recurrent", label: "Recurrent expenditure", ks: ["recurrent"] },
    { key: "capital", label: "Capital expenditure", ks: ["capital"] },
    { key: "financing", label: "Financing", ks: ["financing"] },
    { key: "balance", label: "Surplus / (deficit)", balance: true },
  ];
  METRICS.forEach(m => {
    if (m.balance) {
      m.val = a => sum(a, ["tax", "nonTax", "grants", "other"]) - sum(a, ["recurrent", "capital", "financing"]);
      m.tgt = () => null;
    } else {
      m.val = a => sum(a, m.ks);
      m.tgt = t => { const v = sum(t, m.ks); return v > 0 ? v : null; };
    }
  });
  const M = Object.fromEntries(METRICS.map(m => [m.key, m]));

  const state = { unit: "bn", asOf: null, fys: [], exMetric: "capital", exView: "pct", dtFY: null, cmpA: null, cmpB: null };
  let DATA, FYS, ALL, CAL;
  const charts = {};

  // ---------- helpers ----------
  const $ = id => document.getElementById(id);
  const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const UNITS = {
    bn: { div: 10000, dp: 2, short: "Bn", name: "NRs. Billion" },
    cr: { div: 100, dp: 0, short: "Cr", name: "NRs. Crore" },
    lakh: { div: 1, dp: 0, short: "Lakh", name: "NRs. Lakh" },
  };
  const U = () => UNITS[state.unit];
  const num = (lakh, dp) => {
    const u = U(); const v = lakh / u.div; const d = dp == null ? u.dp : dp;
    const s = Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
    return v < 0 ? `(${s})` : s;
  };
  const money = lakh => `NRs. ${num(lakh)} ${U().short}`;
  const pct = (v, dp = 1) => v == null || !isFinite(v) ? "n/a" : `${v.toFixed(dp)}%`;
  const signed = (v, dp = 1, suf = "%") => v == null || !isFinite(v) ? "n/a" : `${v >= 0 ? "+" : "-"}${Math.abs(v).toFixed(dp)}${suf}`;

  function toBS(iso) {
    const [y, m, d] = CAL.a; const anchor = Date.UTC(y, m - 1, d);
    let n = Math.round((Date.parse(iso) - anchor) / 864e5);
    let yr = Math.min(...Object.keys(CAL.m).map(Number));
    while (CAL.m[yr] && n >= CAL.m[yr].reduce((a, b) => a + b, 0)) { n -= CAL.m[yr].reduce((a, b) => a + b, 0); yr++; }
    if (!CAL.m[yr]) return "";
    let mo = 0; while (n >= CAL.m[yr][mo]) { n -= CAL.m[yr][mo]; mo++; }
    return `${yr}-${String(mo + 1).padStart(2, "0")}-${String(n + 1).padStart(2, "0")}`;
  }
  const bsLong = bs => { const [y, m, d] = bs.split("-").map(Number); const i = (m + 8) % 12; return `${d} ${MONTHS[i]} ${y}`; };
  const fyMonthIdx = bs => (Number(bs.split("-")[1]) + 8) % 12; // Shrawan = 0
  const adLong = iso => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

  // Latest row on or before a date (across all years)
  function rowOn(iso) {
    let lo = 0, hi = ALL.length - 1, ans = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (ALL[mid].ad <= iso) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ALL[ans];
  }
  // Row in a given FY at the same point (same day since Shrawan 1, or the last one before it)
  function rowAtDay(fy, day) {
    const rows = FYS[fy].rows; let best = null;
    for (const r of rows) { if (r.day <= day) best = r; else break; }
    return best;
  }
  const prevFY = fy => { const i = state.allFYs.indexOf(fy); return i > 0 ? state.allFYs[i - 1] : null; };

  // Colour per fiscal year: the as-of year is series 1, the year before it series 2, older years grey.
  function fyColor(fy) {
    const cur = state.asOf.fy;
    if (fy === cur) return css("--series-1");
    const back = state.allFYs.indexOf(cur) - state.allFYs.indexOf(fy);
    if (back === 1) return css("--series-2");
    if (back === 2) return css("--series-3");
    if (back === 3) return css("--series-4");
    return css("--prior");
  }

  // ---------- load ----------
  fetch("data/budget.json", { cache: "no-cache" })
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(init)
    .catch(err => {
      const el = $("loadErr"); el.hidden = false;
      el.innerHTML = `<strong>Data not available yet.</strong><br>The file data/budget.json could not be loaded (${err.message}). If you just set up the site, run the "Update data and publish site" workflow from the Actions tab once.`;
    });

  function init(data) {
    DATA = data; CAL = data.calendar; FYS = {};
    state.allFYs = Object.keys(data.fy).sort();
    ALL = [];
    for (const fy of state.allFYs) {
      const b = data.fy[fy];
      const rows = b.rows.map(r => ({ fy, ad: r[0], bs: r[1], day: r[2], u: r.slice(3, 10), t: r.slice(10, 17) }));
      FYS[fy] = { ...b, rows };
      ALL.push(...rows);
    }
    ALL.sort((a, b) => a.ad < b.ad ? -1 : 1);
    state.asOf = ALL[ALL.length - 1];
    const curI = state.allFYs.indexOf(state.asOf.fy);
    state.fys = state.allFYs.slice(Math.max(0, curI - 3), curI + 1);
    state.dtFY = state.asOf.fy;

    $("asofDate").textContent = `${bsLong(data.lastDateBS)} (${adLong(data.lastDate)})`;
    const upd = new Date(data.updatedUTC);
    $("asofUpd").textContent = `Checked ${upd.toLocaleString("en-GB", { timeZone: "Asia/Kathmandu", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} Nepal time`;

    const d = $("ctlDate"); d.min = ALL[0].ad; d.max = data.lastDate; d.value = data.lastDate;
    d.addEventListener("change", () => { if (d.value) { state.asOf = rowOn(d.value); state.cmpA = state.cmpB = null; renderAll(); } });
    $("ctlUnit").addEventListener("change", e => { state.unit = e.target.value; renderAll(); });
    $("ctlTheme").addEventListener("click", () => {
      const dark = document.documentElement.dataset.theme !== "dark";
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      try { localStorage.setItem("nbt-theme", dark ? "dark" : "light"); } catch (e) {}
      renderAll();
    });

    const sel = $("exMetric");
    sel.innerHTML = METRICS.map(m => `<option value="${m.key}">${m.label}</option>`).join("");
    sel.value = state.exMetric;
    sel.addEventListener("change", () => { state.exMetric = sel.value; renderExplorer(); });
    document.querySelectorAll(".seg button").forEach(b => b.addEventListener("click", () => {
      document.querySelectorAll(".seg button").forEach(x => x.classList.toggle("on", x === b));
      state.exView = b.dataset.v; renderExplorer();
    }));

    const dt = $("dtFY");
    dt.innerHTML = state.allFYs.slice().reverse().map(f => `<option>${f}</option>`).join("");
    dt.addEventListener("change", () => { state.dtFY = dt.value; renderDataTable(); });
    $("dlCSV").addEventListener("click", downloadFY);

    ["cmpA", "cmpB"].forEach(id => {
      const el = $(id); el.min = ALL[0].ad; el.max = data.lastDate;
      el.addEventListener("change", () => { if (el.value) { state[id] = rowOn(el.value); renderCompare(); } });
    });

    ["chCapital", "chRevenue", "chExplorer", "chMonthly", "chMix"].forEach(id => { charts[id] = echarts.init($(id), null, { renderer: "svg" }); });
    window.addEventListener("resize", () => Object.values(charts).forEach(c => c.resize()));
    renderAll();
  }

  function renderAll() {
    const a = state.asOf;
    $("ctlTheme").textContent = document.documentElement.dataset.theme === "dark" ? "Light mode" : "Dark mode";
    $("ctlDate").value = a.ad;
    $("ctlDateBS").textContent = `${bsLong(a.bs)} BS, FY ${a.fy}`;
    renderChips(); renderKPIs();
    renderCurve("chCapital", M.capital, true);
    renderCurve("chRevenue", M.revenue, false);
    renderExplorer(); renderMonthly(); renderYoY(); renderCompare(); renderDataTable();
  }

  function renderChips() {
    const box = $("ctlFY");
    box.innerHTML = state.allFYs.slice().reverse().map(fy =>
      `<button type="button" class="chip ${state.fys.includes(fy) ? "on" : ""}" data-fy="${fy}"><span class="sw" style="background:${fyColor(fy)}"></span>${fy}</button>`).join("");
    box.querySelectorAll(".chip").forEach(c => c.addEventListener("click", () => {
      const fy = c.dataset.fy;
      if (fy === state.asOf.fy) return; // the selected year always stays on
      state.fys = state.fys.includes(fy) ? state.fys.filter(f => f !== fy) : [...state.fys, fy].sort();
      renderAll();
    }));
    if (!state.fys.includes(state.asOf.fy)) state.fys = [...state.fys, state.asOf.fy].sort();
  }

  // ---------- KPI tiles ----------
  function renderKPIs() {
    const a = state.asOf, t = FYS[a.fy].targets, pf = prevFY(a.fy), p = pf ? rowAtDay(pf, a.day) : null, pt = pf ? FYS[pf].targets : null;
    const tiles = [
      ["revenue", "good"], ["receipts", null], ["expenditure", null], ["recurrent", null], ["capital", "good", true], ["financing", null], ["balance", null],
    ];
    $("kpis").innerHTML = tiles.map(([k, dir, hl]) => {
      const m = M[k], v = m.val(a.u), tg = m.tgt(t);
      const share = tg ? v / tg * 100 : null;
      let delta = "";
      if (p) {
        const pv = m.val(p.u), ptg = m.tgt(pt);
        if (m.balance) {
          delta = `Same point ${pf}: ${money(pv)}`;
        } else {
          const g = pv ? (v / pv - 1) * 100 : null;
          const cls = dir && g != null ? (g >= 0 ? "up" : "down") : "";
          delta = `vs same point ${pf}: <span class="${cls}">${signed(g)}</span>${ptg ? ` (then ${pct(pv / ptg * 100)} of budget)` : ""}`;
        }
      }
      const sub = m.balance ? "Total receipts less total expenditure" : tg ? `${pct(share)} of ${money(tg)} budget` : "No annual target";
      return `<div class="kpi ${hl ? "hl" : ""}">
        <div class="kpi-t">${m.label}</div>
        <div class="kpi-v">${money(v)}</div>
        <div class="kpi-p">${sub}</div>
        ${share != null ? `<div class="bar" role="img" aria-label="${pct(share)} of budget"><span style="width:${Math.min(100, share)}%;background:${k === "capital" ? css("--series-1") : css("--text-muted")}"></span></div>` : `<div class="bar" style="visibility:hidden"></div>`}
        <div class="kpi-d">${delta}</div></div>`;
    }).join("");
  }

  // ---------- shared chart pieces ----------
  function baseOpts() {
    const tx = css("--text-secondary"), grid = css("--grid");
    return {
      textStyle: { fontFamily: css("--font"), color: tx },
      grid: { left: 56, right: 18, top: window.innerWidth < 700 ? 64 : 38, bottom: 52, containLabel: false },
      legend: { top: 0, left: 0, icon: "roundRect", itemWidth: 12, itemHeight: 4, textStyle: { color: tx, fontFamily: css("--font") } },
      tooltip: {
        trigger: "axis", backgroundColor: css("--surface-1"), borderColor: css("--border"),
        textStyle: { color: css("--text-primary"), fontFamily: css("--font"), fontSize: 13 },
        axisPointer: { type: "line", lineStyle: { color: css("--text-muted"), width: 1 } },
      },
      yAxisBase: { type: "value", splitLine: { lineStyle: { color: grid } }, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: tx } },
    };
  }
  // X axis for "days since Shrawan 1" with BS month names at each month start (from the as-of year's calendar)
  function fyDayAxis(id) {
    const narrow = id ? $(id).clientWidth < 760 : false;
    const y = Number(state.asOf.fy.split("/")[0]);
    const lens = [...CAL.m[y].slice(3), ...(CAL.m[y + 1] || CAL.m[y]).slice(0, 3)];
    const starts = []; let c = 0; lens.forEach(l => { starts.push(c); c += l; });
    const labelAt = new Map(starts.map((s, i) => [s, narrow ? MONTHS[i].slice(0, 3) : MONTHS[i]]));
    return {
      type: "value", min: 0, max: c,
      axisLine: { lineStyle: { color: css("--border") } },
      axisTick: { customValues: starts, lineStyle: { color: css("--border") } },
      axisLabel: { customValues: starts, color: css("--text-secondary"), formatter: v => labelAt.get(v) || "", hideOverlap: true, fontSize: narrow ? 11 : 12 },
      splitLine: { show: false },
    };
  }
  const tipRow = (color, name, val) => `<div style="display:flex;gap:8px;align-items:center;justify-content:space-between;min-width:220px"><span><span style="display:inline-block;width:10px;height:3px;border-radius:2px;background:${color};margin-right:6px;vertical-align:middle"></span>${name}</span><b>${val}</b></div>`;

  function fySeries(metric, mode) {
    return state.fys.map(fy => {
      const b = FYS[fy], tg = metric.tgt(b.targets);
      const lim = fy === state.asOf.fy ? state.asOf.ad : "9999";
      const data = b.rows.filter(r => r.ad <= lim).map(r => {
        const v = metric.val(r.u);
        const y = mode === "pct" ? (tg ? v / tg * 100 : null) : v / U().div;
        return { value: [r.day, y], bs: r.bs, ad: r.ad, raw: v };
      });
      const cur = fy === state.asOf.fy;
      return {
        name: fy, type: "line", data, showSymbol: false, symbolSize: 8, smooth: false,
        lineStyle: { width: cur ? 2.75 : 2, color: fyColor(fy) }, itemStyle: { color: fyColor(fy) },
        z: cur ? 5 : 2, emphasis: { focus: "series" },
        endLabel: cur && data.length ? { show: true, formatter: p => mode === "pct" ? pct(p.value[1]) : num(p.data.raw), color: css("--text-primary"), fontWeight: 600, fontFamily: css("--font") } : undefined,
      };
    });
  }
  function curveTooltip(mode) {
    return ps => {
      const day = ps[0].value[0];
      const head = `<div style="margin-bottom:4px;color:${css("--text-secondary")}">Day ${day} since Shrawan 1</div>`;
      return head + ps.filter(p => p.seriesType === "line" && p.data && p.data.bs).sort((a, b) => b.seriesName.localeCompare(a.seriesName)).map(p =>
        tipRow(p.color, `${p.seriesName} <span style="color:${css("--text-muted")}">${bsLong(p.data.bs)}</span>`,
          mode === "pct" ? `${pct(p.value[1])} <span style="font-weight:400">(${money(p.data.raw)})</span>` : money(p.data.raw))).join("");
    };
  }

  function renderCurve(id, metric, pace) {
    const o = baseOpts();
    const series = fySeries(metric, "pct");
    if (pace) {
      const max = fyDayAxis().max;
      series.push({ name: "Even pace", type: "line", data: [[0, 0], [max, 100]], showSymbol: false, silent: true,
        lineStyle: { type: [4, 4], width: 1.5, color: css("--pace") }, itemStyle: { color: css("--pace") }, tooltip: { show: false }, z: 1 });
    }
    series.push({ type: "line", data: [], markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: css("--text-muted"), type: "solid", width: 1, opacity: .5 }, data: [{ xAxis: state.asOf.day }] } });
    charts[id].setOption({
      ...o, grid: { ...o.grid, right: 52 },
      legend: { ...o.legend, data: [...state.fys.slice().reverse(), ...(pace ? ["Even pace"] : [])] },
      tooltip: { ...o.tooltip, formatter: curveTooltip("pct") },
      xAxis: fyDayAxis(id),
      yAxis: { ...o.yAxisBase, min: 0, axisLabel: { ...o.yAxisBase.axisLabel, formatter: v => `${v}%` } },
      series,
    }, true);
  }

  // ---------- Explorer ----------
  function renderExplorer() {
    const m = M[state.exMetric], o = baseOpts();
    let view = state.exView;
    if (view === "pct" && (m.balance || !m.tgt(FYS[state.asOf.fy].targets))) view = "amt";
    const unitTxt = U().name;
    const subs = {
      pct: `${m.label}: share of annual budget reached, by days since Shrawan 1`,
      amt: `${m.label}: cumulative amount in ${unitTxt}, by days since Shrawan 1`,
      daily: `${m.label}: amount reported each day in FY ${state.asOf.fy} (${unitTxt}), with 7-report average; dashed line is the same average for FY ${prevFY(state.asOf.fy) || ""}`,
    };
    $("explorerSub").textContent = subs[view] + (view !== state.exView ? " (no budget target for this item, showing amounts)" : "");

    if (view === "daily") {
      const fy = state.asOf.fy, pf = prevFY(fy);
      const flows = (f, lim) => FYS[f].rows.filter(r => r.ad <= lim).map(r => {
        const v = m.balance ? M.balance.val(r.t) : m.val(r.t);
        return { day: r.day, v, bs: r.bs };
      });
      const cur = flows(fy, state.asOf.ad);
      const avg = arr => {
        const rep = arr.filter(x => x.v !== 0); const out = [];
        let q = [];
        for (const x of arr) { if (x.v !== 0) { q.push(x.v); if (q.length > 7) q.shift(); } out.push(q.length ? [x.day, q.reduce((a, b) => a + b, 0) / q.length / U().div] : [x.day, null]); }
        return out;
      };
      const series = [
        { name: `${fy} daily`, type: "bar", data: cur.map(x => ({ value: [x.day, x.v / U().div], bs: x.bs, raw: x.v })), itemStyle: { color: css("--series-1"), borderRadius: [2, 2, 0, 0] }, barMaxWidth: 6 },
        { name: `${fy} 7-report average`, type: "line", data: avg(cur), showSymbol: false, lineStyle: { width: 2, color: css("--text-primary") }, itemStyle: { color: css("--text-primary") } },
      ];
      if (pf) series.push({ name: `${pf} 7-report average`, type: "line", data: avg(flows(pf, "9999")), showSymbol: false, lineStyle: { width: 2, type: [5, 4], color: css("--series-2") }, itemStyle: { color: css("--series-2") } });
      charts.chExplorer.setOption({
        ...o, legend: { ...o.legend },
        tooltip: { ...o.tooltip, formatter: ps => {
          const b = ps.find(p => p.seriesType === "bar");
          const head = `<div style="margin-bottom:4px;color:${css("--text-secondary")}">Day ${ps[0].value[0]}${b ? ` (${bsLong(b.data.bs)})` : ""}</div>`;
          return head + ps.filter(p => p.value[1] != null).map(p => tipRow(p.color, p.seriesName, money(p.value[1] * U().div))).join("");
        } },
        xAxis: fyDayAxis("chExplorer"),
        yAxis: { ...o.yAxisBase, axisLabel: { ...o.yAxisBase.axisLabel, formatter: v => v.toLocaleString("en-IN") } },
        dataZoom: [{ type: "inside" }],
        series,
      }, true);
      return;
    }
    const series = fySeries(m, view);
    if (view === "pct") series.push({ name: "Even pace", type: "line", data: [[0, 0], [fyDayAxis().max, 100]], showSymbol: false, silent: true, lineStyle: { type: [4, 4], width: 1.5, color: css("--pace") }, itemStyle: { color: css("--pace") }, tooltip: { show: false } });
    charts.chExplorer.setOption({
      ...o, grid: { ...o.grid, left: 64, right: 70 },
      legend: { ...o.legend, data: [...state.fys.slice().reverse(), ...(view === "pct" ? ["Even pace"] : [])] },
      tooltip: { ...o.tooltip, formatter: curveTooltip(view) },
      xAxis: fyDayAxis("chExplorer"),
      yAxis: { ...o.yAxisBase, scale: m.balance, axisLabel: { ...o.yAxisBase.axisLabel, formatter: v => view === "pct" ? `${v}%` : v.toLocaleString("en-IN") } },
      dataZoom: [{ type: "inside" }],
      series,
    }, true);
  }

  // ---------- Monthly ----------
  function monthly(fy, lim) {
    const rows = FYS[fy].rows.filter(r => r.ad <= lim);
    const ends = new Array(12).fill(null);
    rows.forEach(r => { ends[fyMonthIdx(r.bs)] = r; });
    const out = []; let prev = new Array(7).fill(0);
    for (let i = 0; i < 12; i++) {
      if (!ends[i]) { out.push(null); continue; }
      out.push(ends[i].u.map((v, j) => v - prev[j])); prev = ends[i].u;
    }
    return out;
  }
  function renderMonthly() {
    const fy = state.asOf.fy, pf = prevFY(fy), o = baseOpts(), div = U().div;
    const cur = monthly(fy, state.asOf.ad), prev = pf ? monthly(pf, "9999") : [];
    $("monthlySub").textContent = `FY ${fy} by BS month, with FY ${pf || ""} expenditure for reference (${U().name})`;
    $("mixSub").textContent = `FY ${fy} expenditure by BS month (${U().name})`;
    const val = (arr, mk) => arr.map(x => x ? +(M[mk].val(x) / div).toFixed(2) : null);
    const surf = css("--surface-1");
    const barStyle = c => ({ color: c, borderRadius: [4, 4, 0, 0], borderColor: surf, borderWidth: 1 });
    const tip = { ...o.tooltip, axisPointer: { type: "shadow", shadowStyle: { color: css("--grid"), opacity: .5 } },
      formatter: ps => `<div style="margin-bottom:4px;color:${css("--text-secondary")}">${ps[0].axisValue}</div>` + ps.filter(p => p.value != null).map(p => tipRow(p.color, p.seriesName, money(p.value * div))).join("") };
    charts.chMonthly.setOption({
      ...o, tooltip: tip,
      xAxis: { type: "category", data: MONTHS, axisLabel: { color: css("--text-secondary"), interval: 0, rotate: window.innerWidth < 700 ? 45 : 0 }, axisLine: { lineStyle: { color: css("--border") } }, axisTick: { show: false } },
      yAxis: { ...o.yAxisBase, axisLabel: { ...o.yAxisBase.axisLabel, formatter: v => v.toLocaleString("en-IN") } },
      series: [
        { name: `Receipts ${fy}`, type: "bar", data: val(cur, "receipts"), itemStyle: barStyle(css("--series-3")), barGap: "10%", barMaxWidth: 18 },
        { name: `Expenditure ${fy}`, type: "bar", data: val(cur, "expenditure"), itemStyle: barStyle(css("--series-1")), barMaxWidth: 18 },
        ...(pf ? [{ name: `Expenditure ${pf}`, type: "line", data: val(prev, "expenditure"), symbol: "circle", symbolSize: 8, lineStyle: { width: 2, type: [5, 4], color: css("--series-2") }, itemStyle: { color: css("--series-2"), borderColor: surf, borderWidth: 2 } }] : []),
      ],
    }, true);
    charts.chMix.setOption({
      ...o, tooltip: tip,
      xAxis: { type: "category", data: MONTHS, axisLabel: { color: css("--text-secondary"), interval: 0, rotate: window.innerWidth < 700 ? 45 : 0 }, axisLine: { lineStyle: { color: css("--border") } }, axisTick: { show: false } },
      yAxis: { ...o.yAxisBase, axisLabel: { ...o.yAxisBase.axisLabel, formatter: v => v.toLocaleString("en-IN") } },
      series: [["recurrent", "Recurrent", "--series-1"], ["capital", "Capital", "--series-2"], ["financing", "Financing", "--series-3"]].map(([k, n, c], i, arr) => ({
        name: n, type: "bar", stack: "x", data: val(cur, k), barMaxWidth: 28,
        itemStyle: { color: css(c), borderColor: surf, borderWidth: 2, borderRadius: i === arr.length - 1 ? [4, 4, 0, 0] : 0 },
      })),
    }, true);
  }

  // ---------- Tables ----------
  const TABLE_ROWS = [
    ["sec", "Receipts"], ["tax"], ["nonTax"], ["revenue", "total"], ["grants"], ["other"], ["receipts", "total"],
    ["sec", "Expenditure"], ["recurrent"], ["capital"], ["financing"], ["expenditure", "total"],
    ["sec", "Balance"], ["balance", "total"],
  ];
  function renderYoY() {
    const a = state.asOf, fys = state.fys.slice().reverse();
    $("yoySub").textContent = `Each fiscal year at day ${a.day} since Shrawan 1 (the point matching ${bsLong(a.bs)}). Amounts in ${U().name}.`;
    const pts = fys.map(fy => ({ fy, r: fy === a.fy ? a : rowAtDay(fy, a.day), t: FYS[fy].targets }));
    const pf = prevFY(a.fy), pr = pts.find(p => p.fy === pf);
    let h = `<thead><tr><th>Line item</th>${pts.map(p => `<th colspan="2" class="${p.fy === a.fy ? "cur" : ""}">${p.fy}${p.r ? ` <span style="text-transform:none;font-weight:400">(${bsLong(p.r.bs)})</span>` : ""}</th>`).join("")}${pr ? `<th>Change vs ${pf}</th>` : ""}</tr>
      <tr><th></th>${pts.map(p => `<th class="${p.fy === a.fy ? "cur" : ""}">Amount</th><th class="${p.fy === a.fy ? "cur" : ""}">% of budget</th>`).join("")}${pr ? "<th></th>" : ""}</tr></thead><tbody>`;
    for (const [k, flag] of TABLE_ROWS) {
      if (k === "sec") { h += `<tr class="sec"><td colspan="${pts.length * 2 + (pr ? 2 : 1)}">${flag}</td></tr>`; continue; }
      const m = M[k];
      h += `<tr class="${flag || ""}"><td>${m.label}</td>`;
      for (const p of pts) {
        const c = p.fy === a.fy ? "cur" : "";
        if (!p.r) { h += `<td class="${c}">n/a</td><td class="${c}">n/a</td>`; continue; }
        const v = m.val(p.r.u), tg = m.tgt(p.t);
        h += `<td class="${c}">${num(v)}</td><td class="${c}">${tg ? pct(v / tg * 100) : ""}</td>`;
      }
      if (pr && pr.r) {
        const v = m.val(a.u), pv = m.val(pr.r.u);
        h += `<td>${m.balance ? num(v - pv) : signed(pv ? (v / pv - 1) * 100 : null)}</td>`;
      }
      h += "</tr>";
    }
    $("tblYoY").innerHTML = h + "</tbody>";
  }

  function renderCompare() {
    const a = state.asOf, pf = prevFY(a.fy);
    const A = state.cmpA || (pf ? rowAtDay(pf, a.day) : ALL[0]);
    const B = state.cmpB || a;
    $("cmpA").value = A.ad; $("cmpB").value = B.ad;
    const tA = FYS[A.fy].targets, tB = FYS[B.fy].targets;
    const head = r => `${bsLong(r.bs)}<br><span style="text-transform:none;font-weight:400">${adLong(r.ad)}, FY ${r.fy}</span>`;
    let h = `<thead><tr><th>Line item (${U().name})</th><th>${head(A)}</th><th>% of budget</th><th>${head(B)}</th><th>% of budget</th><th>Change</th><th>% change</th></tr></thead><tbody>`;
    for (const [k, flag] of TABLE_ROWS) {
      if (k === "sec") { h += `<tr class="sec"><td colspan="7">${flag}</td></tr>`; continue; }
      const m = M[k], va = m.val(A.u), vb = m.val(B.u), ga = m.tgt(tA), gb = m.tgt(tB);
      h += `<tr class="${flag || ""}"><td>${m.label}</td><td>${num(va)}</td><td>${ga ? pct(va / ga * 100) : ""}</td><td>${num(vb)}</td><td>${gb ? pct(vb / gb * 100) : ""}</td><td>${num(vb - va)}</td><td>${m.balance || !va ? "" : signed((vb / va - 1) * 100)}</td></tr>`;
    }
    $("tblCmp").innerHTML = h + "</tbody>";
  }

  const DT_COLS = ["tax", "nonTax", "grants", "other", "receipts", "recurrent", "capital", "financing", "expenditure", "balance"];
  function renderDataTable() {
    const fy = state.dtFY; $("dtFY").value = fy;
    $("dataSub").textContent = `Cumulative figures for FY ${fy} as reported each day, in ${U().name}. Newest first.`;
    const rows = FYS[fy].rows.slice().reverse();
    let h = `<thead><tr><th>Date (BS)</th><th>Date (AD)</th>${DT_COLS.map(k => `<th>${M[k].label}</th>`).join("")}</tr></thead><tbody>`;
    h += rows.map(r => `<tr><td>${r.bs}</td><td>${r.ad}</td>${DT_COLS.map(k => `<td>${num(M[k].val(r.u))}</td>`).join("")}</tr>`).join("");
    $("tblData").innerHTML = h + "</tbody>";
  }
  function downloadFY() {
    const fy = state.dtFY, b = FYS[fy];
    const cols = ["tax", "nonTax", "grants", "other", "recurrent", "capital", "financing"];
    const lines = [["date_ad", "date_bs", "day_of_fy", ...cols.map(c => `upto_${c}_lakh`), ...cols.map(c => `today_${c}_lakh`), ...cols.map(c => `budget_${c}_lakh`)].join(",")];
    b.rows.forEach(r => lines.push([r.ad, r.bs, r.day, ...r.u, ...r.t, ...b.targets].join(",")));
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = `nepal-budget-${fy.replace("/", "-")}.csv`; a.click(); URL.revokeObjectURL(a.href);
  }
})();
