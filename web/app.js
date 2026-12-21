/* Ice Oracle front end. The pick and readings math mirrors oracle/*.py. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const $app = $("app");
  const S = { app: null, ledger: { picks: {} }, settings: {}, teams: {}, byId: {}, byDay: {}, days: [], hosted: false };
  const HFA = 40, NUM_MAX = 48, AST_MAX = 4;
  const TUNED = [2023, 2024];

  // ---------------------------------------------------------------- readings (same rules as oracle/readings.py)
  const ANIMALS = ["Rat", "Ox", "Tiger", "Cat", "Dragon", "Snake", "Horse", "Goat", "Monkey", "Rooster", "Dog", "Pig"];
  const NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 22, 33];
  const FIELDS = [["born_day", "Born day", 1], ["life_path", "Life path", 2], ["pinnacle", "Pinnacle", 3]];
  const ENEMIES = ["1,9", "2,9", "3,4", "4,5", "5,6", "7,8", "9,11", "9,22"];
  function numRel(a, b) {
    const pair = [a, b].sort((x, y) => x - y).join();
    if (ENEMIES.includes(pair)) return [-3, "Enemies"];
    if (pair === "7,11") return [4, "Soulmates"];
    if (a === b) return [3, "Match"];
    if (a > 9 || b > 9) return [2, "Master"];
    return a % 3 === b % 3 ? [2, "Friendly"] : [0, "Neutral"];
  }
  function animalRel(a, b) {
    const i = ANIMALS.indexOf(a), j = ANIMALS.indexOf(b), gap = Math.abs(i - j);
    if (!gap) return [0, "Same"];
    if (i + j === 1) return [4, "Soulmates"];
    if (gap === 6) return [-3, "Enemies"];
    return gap % 4 === 0 ? [3, "Trine"] : [0, "Neutral"];
  }
  const complete = t => t.animal != null && FIELDS.every(([k]) => t[k] != null);
  function score(t, gn) {
    const factors = FIELDS.flatMap(([k, label, w]) => [["life_path", "game life path"], ["day", "game day"]].map(([gk, vs]) => {
      // A pinnacle counts only when it exactly matches the game number.
      const [pts, rel] = k === "pinnacle" && t[k] !== gn[gk] ? [0, "No match"] : numRel(t[k], gn[gk]);
      return { label, team: t[k], vs, game: gn[gk], rel, pts, w };
    }));
    const [astro, astroRel] = animalRel(t.animal, gn.animal);
    return { factors, num: factors.reduce((s, f) => s + f.pts * f.w, 0), astro, astroRel };
  }

  // ---------------------------------------------------------------- pick math
  const sigmoid = x => 1 / (1 + Math.exp(-x));
  const logit = p => Math.log(p / (1 - p));
  const readVal = r => (S.settings.w_astro / 10) * (r.astro / AST_MAX) + (S.settings.w_num / 10) * (r.num / NUM_MAX) * 2;
  function evalGame(g) {
    const gn = S.app.dates[g.gameday], ready = complete(S.teams[g.home]) && complete(S.teams[g.away]);
    const h = ready ? score(S.teams[g.home], gn) : null, a = ready ? score(S.teams[g.away], gn) : null;
    const rh = ready ? readVal(h) : 0, ra = ready ? readVal(a) : 0, od = rh - ra;
    const lam = (S.settings.influence / 100) * 0.3;
    const pHome = sigmoid(logit(g.p_elo) + lam * od);
    const pick = pHome >= 0.5 ? g.home : g.away;
    const even = Math.abs(od) < 1e-9, fav = !ready || even ? null : od > 0 ? g.home : g.away;
    const badge = !ready ? "pending" : even ? "even" : fav === pick ? "agree" : "favor";
    return { gn, ready, h, a, rh, ra, od, lam, pHome, pick, conf: Math.max(pHome, 1 - pHome), pRead: sigmoid(od / 2.5), badge, fav };
  }
  const played = g => g.home_score !== null;
  const winner = g => (g.home_score > g.away_score ? g.home : g.away);
  // American odds <-> probability
  const implied = ml => (ml < 0 ? -ml / (100 - ml) : 100 / (100 + ml));
  const fairLine = p => Math.round(p >= 0.5 ? (-100 * p) / (1 - p) : (100 * (1 - p)) / p);

  // ---------------------------------------------------------------- format
  const pct = (x, d = 1) => (x == null ? "—" : (100 * x).toFixed(d) + "%");
  const sgn = (x, d = 0) => (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(d);
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const tname = a => esc(S.teams[a].name);
  const seasonName = s => `${s}–${String((s + 1) % 100).padStart(2, "0")}`;
  const dayName = (d, long) => new Date(d + "T12:00:00").toLocaleDateString("en-US", long ? { weekday: "long", month: "long", day: "numeric" } : { weekday: "short", month: "short", day: "numeric" });
  function puckDrop(g) {
    let [h, m] = g.gametime.split(":").map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"} ET`;
  }
  const extra = g => (["OT", "SO"].includes(g.decided) ? " " + g.decided : "");
  const BADGE = { agree: () => "Readings agree", even: () => "Readings even", favor: e => `Readings favor ${e.fav}`, pending: () => "Readings need team info" };
  const badgeText = e => BADGE[e.badge](e);
  function market(g) {
    if (!g.odds) return null;
    const h = implied(g.odds.home), a = implied(g.odds.away), pH = h / (h + a); // remove the bookmaker's margin
    return { pH, fav: Math.abs(pH - 0.5) < 1e-9 ? null : pH > 0.5 ? g.home : g.away };
  }

  // ---------------------------------------------------------------- data
  const getJSON = async u => { const r = await fetch(u, { cache: "no-store" }); if (!r.ok) throw new Error(r.status); return r.json(); };
  async function post(u, body) {
    const r = await fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    return j;
  }
  async function load() {
    S.app = await getJSON("data/app.json");
    S.ledger = await getJSON("data/ledger.json").catch(() => ({ picks: {} }));
    S.byId = {}; S.byDay = {};
    for (const g of S.app.games) { S.byId[g.id] = g; (S.byDay[g.gameday] ||= []).push(g); }
    S.days = Object.keys(S.byDay).sort();
    try {
      S.settings = await getJSON("api/settings"); S.teams = await getJSON("api/teams");
    } catch (e) { // published copy with no local server behind it
      S.hosted = true; S.teams = S.app.teams; S.settings = { ...S.app.settings };
      try { Object.assign(S.settings, JSON.parse(localStorage.getItem("ice-oracle-settings") || "{}")); } catch (e2) {}
    }
    $("stamp").textContent = `Data refreshed ${new Date(S.app.generated_at).toLocaleString()}.`;
  }

  // ---------------------------------------------------------------- router
  function route() {
    const h = location.hash.replace(/^#\/?/, "").split("/");
    const tab = ["teams", "ledger", "backtest", "settings"].includes(h[0]) ? h[0] : "slate";
    document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === tab));
    if (h[0] === "g" && S.byId[h[1]]) renderGame(S.byId[h[1]]);
    else if (tab === "teams") renderTeams();
    else if (tab === "ledger") renderLedger(h[1] === "all");
    else if (tab === "backtest") renderBacktest();
    else if (tab === "settings") renderSettings();
    else renderSlate(h[0] === "d" && S.byDay[h[1]] ? h[1] : S.app.current);
    window.scrollTo(0, 0);
  }

  // ---------------------------------------------------------------- slate
  function card(g) {
    const ev = evalGame(g), mk = market(g), p = played(g);
    const row = (t, rec, sc) => `<div class="trow ${t === ev.pick ? "picked" : ""}"><span class="ab">${t}</span><span class="nm">${tname(t)}</span><span class="rec">${rec}</span>${p ? `<span class="sc">${sc}</span>` : ""}</div>`;
    const res = p ? (winner(g) === ev.pick ? `<span class="result win">✓ Hit</span>` : `<span class="result loss">✗ Miss</span>`) : "";
    return `<a class="card" href="#/g/${g.id}">
      <div class="when"><span>${puckDrop(g)}${p ? " · Final" + extra(g) : ""}</span><span>${g.neutral ? "Neutral site" : g.po ? "Playoffs" : ""}</span></div>
      <div class="teams">${row(g.away, g.rec_away, g.away_score)}${row(g.home, g.rec_home, g.home_score)}</div>
      <div class="pickline"><span class="lbl">Pick</span><span class="who">${tname(ev.pick)}</span><span class="pct">${pct(ev.conf)}</span></div>
      <div class="bar"><span style="width:${(100 * ev.conf).toFixed(1)}%"></span></div>
      <div class="meta"><span>Fair line <b>${sgn(fairLine(ev.conf))}</b></span>${mk ? `<span>${esc(g.odds.book)} <b>${sgn(ev.pick === g.home ? g.odds.home : g.odds.away)}</b></span>` : ""}${mk && mk.fav && mk.fav !== ev.pick ? `<span class="flag">⚑ Market favors ${mk.fav}</span>` : ""}</div>
      <div class="badges"><span class="rbadge ${ev.ready ? "" : "off"}">${badgeText(ev)}</span>${res}</div></a>`;
  }
  function renderSlate(day) {
    const games = S.byDay[day], i = S.days.indexOf(day), prev = S.days[i - 1], next = S.days[i + 1];
    const done = games.filter(played), hits = done.filter(g => winner(g) === evalGame(g).pick).length;
    const missing = Object.values(S.teams).filter(t => !complete(t)).length;
    $app.innerHTML = `
      <div class="weekbar"><h1>${dayName(day, true)}<small>${seasonName(games[0].season)}${done.length ? ` · picks ${hits}–${done.length - hits}` : ""}</small></h1>
        <div class="seg"><button id="prev" ${prev ? "" : "disabled"} aria-label="Previous game day">‹</button>
          <input type="date" id="day" aria-label="Go to date" value="${day}" min="${S.days[0]}" max="${S.days.at(-1)}">
          <button id="next" ${next ? "" : "disabled"} aria-label="Next game day">›</button>
          ${day === S.app.current ? "" : `<button id="today">Today</button>`}
          ${S.hosted ? "" : `<button id="refresh">Refresh scores</button>`}</div></div>
      <div class="legend"><span><i style="background:var(--pick)"></i>Model pick (strength + home ice${S.settings.influence ? ` + readings at ${S.settings.influence}` : ""})</span><span><i style="background:var(--read)"></i>Your readings</span><span><i style="background:var(--warn)"></i>Model and market disagree</span></div>
      <p class="note" id="msg" role="status" ${missing ? "" : "hidden"}>${missing ? `${missing} of 32 teams still need their info before readings show for every game. <a href="#/teams">Enter team info</a>` : ""}</p>
      <div class="grid">${games.map(card).join("")}</div>`;
    const go = d => (location.hash = "#/d/" + d);
    $("prev").onclick = () => go(prev);
    $("next").onclick = () => go(next);
    $("day").onchange = e => { if (e.target.value) go(S.days.find(d => d >= e.target.value) || S.days.at(-1)); };
    if ($("today")) $("today").onclick = () => (location.hash = "#/");
    if ($("refresh")) $("refresh").onclick = async e => {
      const say = t => { if ($("msg")) { $("msg").hidden = false; $("msg").textContent = t; } };
      e.target.disabled = true; e.target.textContent = "Refreshing…";
      try {
        const r = await post("api/refresh", {});
        const here = location.hash;
        await load();
        if (location.hash === here && $("refresh")) { route(); if (r.warnings.length) say(r.warnings.join(" ")); }
      } catch (err) {
        say("Refresh failed: " + err.message); e.target.disabled = false; e.target.textContent = "Refresh scores";
      }
    };
  }

  // ---------------------------------------------------------------- game detail
  function readingsPanel(team, r, val, gn) {
    const t = S.teams[team], c = n => (n > 0 ? "pos" : n < 0 ? "neg" : "");
    return `<div class="panel read"><h2>${tname(team)}</h2><div class="tablewrap"><table>
      <thead><tr><th>Team number</th><th>Against</th><th>Relationship</th><th class="r">Pts × wt</th><th class="r">Score</th></tr></thead><tbody>
      ${r.factors.map(f => `<tr><td>${f.label} <b>${f.team}</b></td><td>${f.vs} <b>${f.game}</b></td><td>${f.rel}</td><td class="r">${sgn(f.pts)} × ${f.w}</td><td class="r ${c(f.pts)}">${sgn(f.pts * f.w)}</td></tr>`).join("")}
      <tr class="tot"><td colspan="4">Numerology total</td><td class="r">${sgn(r.num)}</td></tr>
      <tr><td>Animal <b>${t.animal}</b></td><td>year <b>${gn.animal}</b></td><td>${r.astroRel}</td><td></td><td class="r ${c(r.astro)}">${sgn(r.astro)}</td></tr>
      <tr class="tot"><td colspan="4">Readings score</td><td class="r read-ink">${val.toFixed(2)}</td></tr></tbody></table></div></div>`;
  }
  function renderGame(g) {
    const ev = evalGame(g), mk = market(g), led = S.ledger.picks[g.id], hfa = g.neutral ? 0 : HFA;
    const both = p => `${g.away} ${pct(1 - p)} · ${g.home} ${pct(p)}`;
    $app.innerHTML = `
      <a class="back" href="#/d/${g.gameday}">‹ ${dayName(g.gameday)}</a>
      <div class="matchup"><h1>${tname(g.away)} at ${tname(g.home)}</h1><span class="muted">${puckDrop(g)} · ${esc(g.stadium)}${g.neutral ? " · neutral site" : ""}</span>
        ${played(g) ? `<span class="result ${winner(g) === ev.pick ? "win" : "loss"}">Final${extra(g)}: ${g.away} ${g.away_score}, ${g.home} ${g.home_score}</span>` : ""}</div>
      <div class="panel pickp"><h2>Pick: ${tname(ev.pick)} · ${pct(ev.conf)}</h2><dl class="kv">
        <dt>Strength + home ice</dt><dd>${both(g.p_elo)}</dd>
        <dt class="read-ink">Readings lean</dt><dd class="read-ink">${ev.ready ? both(ev.pRead) : "Waiting for team info"}</dd>
        <dt>Readings influence</dt><dd>${S.settings.influence} of 100</dd>
        <dt>Combined</dt><dd>${both(ev.pHome)}</dd>
        <dt>Fair line</dt><dd>${g.away} ${sgn(fairLine(1 - ev.pHome))} · ${g.home} ${sgn(fairLine(ev.pHome))}</dd>
        ${mk ? `<dt>${esc(g.odds.book)}</dt><dd>${g.away} ${sgn(g.odds.away)} · ${g.home} ${sgn(g.odds.home)} <span class="muted">(about ${both(mk.pH)})</span></dd>` : ""}
        ${led ? `<dt>Ledger</dt><dd>${led.pick} ${pct(led.conf)}${led.outcome ? " · " + led.outcome : " · pending"}</dd>` : ""}</dl></div>
      <div class="panel"><h2>Strength rating (average is 1505)</h2><dl class="kv">
        <dt>${tname(g.away)}</dt><dd>${g.elo_away.toFixed(0)} · ${g.rec_away}</dd>
        <dt>${tname(g.home)}</dt><dd>${g.elo_home.toFixed(0)} · ${g.rec_home}</dd>
        <dt>Home ice</dt><dd>${hfa ? "+" + hfa : "0 (neutral site)"}</dd>
        <dt>Difference</dt><dd>${sgn(g.diff)} (positive favors ${g.home})</dd></dl></div>
      <div class="panel read"><h2>Your readings</h2><div class="chips"><span class="chip">Game day ${ev.gn.day}</span><span class="chip">Game life path ${ev.gn.life_path}</span><span class="chip">Year of the ${ev.gn.animal}</span><span class="chip">${badgeText(ev)}</span></div>
        ${ev.ready ? "" : `<a href="#/teams">Enter team info</a> for both teams to see the breakdown.`}</div>
      ${ev.ready ? `<div class="cols">${readingsPanel(g.away, ev.a, ev.ra, ev.gn)}${readingsPanel(g.home, ev.h, ev.rh, ev.gn)}</div>` : ""}`;
  }

  // ---------------------------------------------------------------- team entry
  function renderTeams() {
    const list = Object.entries(S.teams).sort((a, b) => (a[1].city + a[1].name).localeCompare(b[1].city + b[1].name));
    const opts = (vals, cur) => `<option value="">–</option>` + vals.map(v => `<option ${v === cur ? "selected" : ""}>${v}</option>`).join("");
    const status = t => { const n = [...FIELDS.map(f => f[0]), "animal"].filter(k => t[k] != null).length; return n === 4 ? "✓ Complete" : `${n} of 4`; };
    $app.innerHTML = `
      <div class="weekbar"><h1>Teams<small id="count"></small></h1></div>
      <div class="progress"><span id="prog"></span></div>
      <p class="note">${S.hosted ? "Team info can only be edited in the copy of the app on your computer." : "Same four things as the NFL app. Each choice saves as you make it, so you can stop and come back anytime."}</p>
      <div class="entry">${list.map(([a, t]) => `<section class="tcard ${complete(t) ? "done" : ""}" data-t="${a}">
        <header><b>${esc(t.city)} ${esc(t.name)}</b><span class="st" role="status">${status(t)}</span></header>
        <div class="fields">${FIELDS.map(([k, l]) => `<label>${l}<select data-k="${k}" ${S.hosted ? "disabled" : ""}>${opts(NUMBERS, t[k])}</select></label>`).join("")}
        <label>Animal<select data-k="animal" ${S.hosted ? "disabled" : ""}>${opts(ANIMALS, t.animal)}</select></label></div></section>`).join("")}</div>`;
    const tally = () => {
      const n = Object.values(S.teams).filter(complete).length;
      $("count").textContent = `${n} of 32 complete`; $("prog").style.width = (100 * n) / 32 + "%";
    };
    tally();
    let queue = Promise.resolve(); // one save at a time, in order
    $app.querySelector(".entry").onchange = e => {
      const box = e.target.closest(".tcard"), abbr = box.dataset.t, t = S.teams[abbr], v = e.target.value, st = box.querySelector(".st");
      t[e.target.dataset.k] = v === "" ? null : e.target.dataset.k === "animal" ? v : +v;
      const body = { abbr, born_day: t.born_day, life_path: t.life_path, pinnacle: t.pinnacle, animal: t.animal };
      queue = queue.then(() => post("api/teams", body)).then(
        () => { st.classList.remove("err"); st.textContent = status(t); },
        () => { st.classList.add("err"); st.textContent = "Not saved. Is the app still running?"; });
      box.classList.toggle("done", complete(t)); tally();
    };
  }

  // ---------------------------------------------------------------- ledger
  function renderLedger(all) {
    const list = Object.values(S.ledger.picks).filter(e => e.season === S.byDay[S.app.current][0].season).sort((a, b) => b.gameday.localeCompare(a.gameday) || a.id.localeCompare(b.id));
    const rec = l => { const d = l.filter(e => e.outcome), w = d.filter(e => e.outcome === "win").length; return { w, l: d.length - w, hit: d.length ? w / d.length : null }; };
    const tile = (label, l, c = "") => { const r = rec(l); return `<div class="tile ${c}"><span>${label}</span><b>${pct(r.hit)}</b><em>${r.w}–${r.l}</em></div>`; };
    const days = [...new Set(list.map(e => e.gameday))], show = all ? days : days.slice(0, 10);
    const rd = e => ({ agree: "agree", even: "even", favor: "favor " + e.readings_fav, pending: "—" }[e.readings]);
    const back = list.filter(e => e.source === "backfill").length;
    $app.innerHTML = `
      <div class="weekbar"><h1>Ledger<small>${seasonName(S.byDay[S.app.current][0].season)} to date</small></h1></div>
      <div class="tiles">${tile("All picks", list)}${tile("Saved before the game", list.filter(e => e.source === "live"))}${tile("60%+ picks", list.filter(e => e.conf >= 0.6))}
        ${tile("Readings agreed", list.filter(e => e.readings === "agree"), "read")}${tile("Readings disagreed", list.filter(e => e.readings === "favor"), "read")}</div>
      ${back ? `<p class="note">${back} picks are marked “backfilled”: they were worked out after the games, using only results from before each one. They weren't saved in advance.</p>` : ""}
      <div class="panel tablewrap"><table><thead><tr><th>Game</th><th>Pick</th><th class="r">Conf.</th><th>Readings</th><th>Score</th><th>Result</th><th>Saved</th></tr></thead><tbody>
      ${show.map(d => { const l = list.filter(e => e.gameday === d), r = rec(l); return `<tr><th colspan="7">${dayName(d)}${r.hit == null ? "" : ` · ${r.w}–${r.l}`}</th></tr>` + l.map(e => `<tr><td><a href="#/g/${e.id}">${e.away} @ ${e.home}</a></td><td class="pick-ink"><b>${e.pick}</b></td><td class="r">${pct(e.conf)}</td><td class="read-ink">${rd(e)}</td><td>${esc(e.score || "—")}</td><td>${e.outcome ? `<span class="result ${e.outcome}">${e.outcome === "win" ? "✓" : "✗"}</span>` : "pending"}</td><td class="muted small">${{ backfill: "backfilled", late: "after start", live: "before game" }[e.source]}</td></tr>`).join(""); }).join("")}</tbody></table></div>
      ${show.length < days.length ? `<a href="#/ledger/all">Show all ${days.length} days</a>` : ""}`;
  }

  // ---------------------------------------------------------------- backtest
  function renderBacktest() {
    const mk = () => ({ w: 0, l: 0, b: 0 });
    const add = (s, p, hw) => { (p >= 0.5) === hw ? s.w++ : s.l++; s.b += (p - hw) ** 2; };
    const row = (label, s, brier) => { const n = s.w + s.l; return `<tr><td>${label}</td><td class="r">${s.w}–${s.l}</td><td class="r">${n ? pct(s.w / n) : "—"}</td>${brier ? `<td class="r">${n ? (s.b / n).toFixed(4) : "—"}</td>` : ""}</tr>`; };
    const nReady = Object.values(S.teams).filter(complete).length, pHomeOnly = 1 / (1 + 10 ** (-HFA / 400));
    const blocks = [...new Set(S.app.games.filter(played).map(g => g.season))].reverse().map(se => {
      const t = { home: mk(), read: mk(), str: mk(), comb: mk(), agree: mk(), favor: mk() };
      const B = { "50–54%": mk(), "55–59%": mk(), "60–64%": mk(), "65%+": mk() };
      for (const g of S.app.games) {
        if (g.season !== se || !played(g)) continue;
        const hw = g.home_score > g.away_score, ev = evalGame(g);
        add(t.home, g.neutral ? 0.5 : pHomeOnly, hw); add(t.str, g.p_elo, hw); add(t.comb, ev.pHome, hw);
        add(B[ev.conf >= 0.65 ? "65%+" : ev.conf >= 0.6 ? "60–64%" : ev.conf >= 0.55 ? "55–59%" : "50–54%"], ev.pHome, hw);
        if (ev.fav) { add(t.read, ev.pRead, hw); add((ev.od > 0) === (g.p_elo >= 0.5) ? t.agree : t.favor, g.p_elo, hw); }
      }
      return `<div class="panel"><h2>${seasonName(se)}${se === S.byDay[S.app.current][0].season ? " to date" : ""} <span class="muted small">· ${TUNED.includes(se) ? "used for tuning, so it flatters the model" : "fair test"}</span></h2>
        <div class="tablewrap"><table><thead><tr><th>Method</th><th class="r">Record</th><th class="r">Hit rate</th><th class="r">Brier</th></tr></thead><tbody>
        ${row("Always the home team", t.home, 1)}${row(`<span class="pick-ink">Strength + home ice</span>`, t.str, 1)}
        ${row(`<span class="read-ink">Readings only</span>`, t.read, 1)}${row(`Combined (influence ${S.settings.influence})`, t.comb, 1)}</tbody></table></div>
        <div class="cols" style="margin-top:12px"><div class="tablewrap"><table><thead><tr><th>Confidence</th><th class="r">Record</th><th class="r">Hit rate</th></tr></thead><tbody>${Object.entries(B).map(([k, v]) => row(k, v)).join("")}</tbody></table></div>
        <div class="tablewrap"><table><thead><tr><th>Strength pick when readings…</th><th class="r">Record</th><th class="r">Hit rate</th></tr></thead><tbody>${row("agree", t.agree)}${row("disagree", t.favor)}</tbody></table></div></div></div>`;
    }).join("");
    $app.innerHTML = `<div class="weekbar"><h1>Backtest<small>overtime, shootouts and playoffs included</small></h1></div>
      <p class="note">${nReady < 32 ? `Readings rows only count games where both teams are filled in (${nReady} of 32 so far). ` : ""}Readings use each team's current numbers for every season, so past seasons are off wherever a pinnacle has since changed. Brier is the average squared error of the win chance: lower is better, and always saying 50% scores 0.25.</p>${blocks}`;
  }

  // ---------------------------------------------------------------- settings
  function renderSettings() {
    const DEF = { influence: 0, w_astro: 25, w_num: 75 };
    const slider = (k, label, help, c = "") => `<div class="slider ${c}"><label for="${k}">${label}<output id="${k}-o">${S.settings[k]}</output></label><input type="range" id="${k}" min="0" max="100" value="${S.settings[k]}"><p>${help}</p></div>`;
    $app.innerHTML = `<div class="weekbar"><h1>Settings</h1></div><div class="panel">
      ${slider("influence", "Readings influence", "0 picks on strength and home ice only. Raise it to let your readings move the picks.", "inf")}
      ${slider("w_astro", "Astrology weight", "Team animal against the year's animal.")}
      ${slider("w_num", "Numerology weight", "Born day, life path and pinnacle against the game date. A pinnacle counts only when it exactly matches the game day or game life path.")}
      <div class="seg"><button id="reset">Reset to 0 / 25 / 75</button><span class="muted small" id="saved" role="status" style="align-self:center"></span></div></div>
      <p class="note">Slate and backtest change right away. The ledger uses these settings at the next refresh; games that have started keep the pick they had.</p>`;
    const say = t => { if ($("saved")) $("saved").textContent = t; };
    let timer;
    const save = () => { clearTimeout(timer); timer = setTimeout(async () => {
      try {
        if (S.hosted) localStorage.setItem("ice-oracle-settings", JSON.stringify(S.settings)); else await post("api/settings", S.settings);
        say(S.hosted ? "Saved on this device." : "Saved.");
      } catch (e) { say("Couldn't save. Is the app still running?"); }
    }, 250); };
    Object.keys(DEF).forEach(k => ($(k).oninput = e => { S.settings[k] = +e.target.value; $(k + "-o").textContent = e.target.value; save(); }));
    $("reset").onclick = () => { S.settings = { ...DEF }; renderSettings(); post("api/settings", DEF).catch(() => {}); try { localStorage.removeItem("ice-oracle-settings"); } catch (e) {} };
  }

  load().then(() => { window.addEventListener("hashchange", route); route(); })
    .catch(() => { $app.innerHTML = `<div class="empty"><h2>Couldn't load the data</h2><p>Close the app and start it again.</p></div>`; });
})();
