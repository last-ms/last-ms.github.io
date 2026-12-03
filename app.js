// Last Man Standing — Premier League. Static site backed by Firebase (Google sign-in + Firestore).
// Security lives in firestore.rules; this file is the interface.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut,
  connectAuthEmulator, signInWithCredential
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, connectFirestoreEmulator, doc, collection, onSnapshot, setDoc, updateDoc,
  writeBatch, arrayUnion, arrayRemove, serverTimestamp, Timestamp, query, where
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js?v=a4be7e9ef1";

const TEAMS = {
  ARS: ["Arsenal", "#EF0107", "#fff"], AVL: ["Aston Villa", "#670E36", "#95BFE5"], BOU: ["Bournemouth", "#DA291C", "#000"],
  BRE: ["Brentford", "#E30613", "#fff"], BHA: ["Brighton", "#0057B8", "#fff"], CHE: ["Chelsea", "#034694", "#fff"],
  COV: ["Coventry City", "#59CBE8", "#00274C"], CRY: ["Crystal Palace", "#1B458F", "#fff"], EVE: ["Everton", "#003399", "#fff"],
  FUL: ["Fulham", "#F5F5F5", "#000"], HUL: ["Hull City", "#F5A12D", "#000"], IPS: ["Ipswich Town", "#3A64A3", "#fff"],
  LEE: ["Leeds United", "#FFCD00", "#1D428A"], LIV: ["Liverpool", "#C8102E", "#F6EB61"], MCI: ["Man City", "#6CABDD", "#1C2C5B"],
  MUN: ["Man United", "#DA291C", "#FBE122"], NEW: ["Newcastle", "#241F20", "#fff"], NFO: ["Nott'm Forest", "#DD0000", "#fff"],
  SUN: ["Sunderland", "#EB172B", "#fff"], TOT: ["Tottenham", "#132257", "#fff"]
};
const DEADLINE_MINS = 60;
const S = {
  user: null, authReady: false, game: null, gameLoaded: false, fixtures: {}, players: {}, rounds: {},
  mine: {}, rev: {}, loaded: { fixtures: false, players: false, rounds: false, mine: false }, sel: null, busy: false, draft: {}, adminGw: null, nick: ""
};

/* ---------- Firebase ---------- */
const configured = firebaseConfig && firebaseConfig.apiKey && !String(firebaseConfig.apiKey).startsWith("PASTE");
const emulator = new URLSearchParams(location.search).has("emulator");
let auth = null, db = null;
if (configured || emulator) {
  const app = initializeApp(configured ? firebaseConfig : { apiKey: "demo-key", projectId: "demo-lms", authDomain: "localhost" });
  auth = getAuth(app); db = getFirestore(app);
  if (emulator) { connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true }); connectFirestoreEmulator(db, "127.0.0.1", 8080); }
}
const me = () => S.user && S.user.uid;
const isOrganiser = () => !!(S.game && me() && S.game.organiser === me());
const gid = g => "gw" + g;

/* ---------- Helpers ---------- */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const tname = c => (TEAMS[c] || [c])[0];
const crest = (c, small) => { const t = TEAMS[c] || [c, "#888", "#fff"]; return `<span class="crest" style="background:${t[1]};color:${t[2]}${small ? ";width:26px;height:26px;font-size:9px" : ""}">${esc(c)}</span>`; };
const fmtDay = d => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London" }).format(d);
/* UK time in a friendly 12-hour style: "7pm", "7:30pm". */
function clock(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/London" }).formatToParts(d).map(x => [x.type, x.value]));
  const h = +p.hour, m = p.minute;
  return `${h % 12 || 12}${m !== "00" ? ":" + m : ""}${h < 12 ? "am" : "pm"}`;
}
const fmtTime = d => clock(d);
/* "Wed 2 Dec 7pm" */
const fmtShort = d => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/London" }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${clock(d)}`;
};
const num = v => typeof v === "number" && isFinite(v);
const startGw = () => (S.game && S.game.startGw) || 13;
const fx = gw => S.fixtures[gw];
function deadline(gw) {
  const f = fx(gw); if (!f) return null;
  if (f.deadline && f.deadline.toMillis) return new Date(f.deadline.toMillis());
  if (!f.matches || !f.matches.length) return null;
  return new Date(Math.min(...f.matches.map(m => Date.parse(m.ko))) - DEADLINE_MINS * 60000);
}
const settled = m => m.pp || (num(m.hs) && num(m.as));
function matchFor(gw, team) { const f = fx(gw); return f && f.matches.find(m => m.h === team || m.a === team); }
function resultFor(gw, team) {
  if (!team) return "N";
  const m = matchFor(gw, team); if (!m) return "N";
  if (m.pp) return "P";
  if (!num(m.hs) || !num(m.as)) return "?";
  const mine = m.h === team ? m.hs : m.as, theirs = m.h === team ? m.as : m.hs;
  return mine > theirs ? "W" : mine === theirs ? "D" : "L";
}
const RES_LABEL = { W: "Won", D: "Drew", L: "Lost", P: "Postponed", N: "No pick", X: "Team already used", "?": "Playing" };
const sub = (uid, gw) => !!(S.rounds[gw] && S.rounds[gw].submitted && S.rounds[gw].submitted[uid]);
const nameOf = uid => (S.players[uid] && S.players[uid].nick) || "Player";

/* Picks show once the deadline passes (the same test the database applies). */
function revealedFor(gw) {
  const dl = deadline(gw);
  return !!dl && Date.now() >= dl.getTime();
}
/* A revealed pick: your own from your private copy, everyone else's once the database lets us read it. undefined = not known yet. */
function pickOf(uid, gw) {
  if (uid === me()) return S.mine[gw] || (sub(uid, gw) ? undefined : null);
  const k = gid(gw) + "_" + uid;
  if (k in S.rev) return S.rev[k];
  return sub(uid, gw) ? undefined : null;
}

/* Replay every gameweek from the start to work out who is still in. */
function compute() {
  const now = Date.now();
  let alive = new Set(Object.keys(S.players));
  const out = {}, used = {};
  let rollover = null;
  let winner = null, pendingGw = null;
  const sg = startGw();
  for (let gw = sg; gw <= 38; gw++) {
    const f = fx(gw), dl = deadline(gw);
    if (!f || !dl || now < dl.getTime()) break;
    let missing = false;
    const res = {};
    for (const uid of alive) {
      const team = pickOf(uid, gw);
      if (team === undefined) { missing = true; continue; }
      res[uid] = !team ? "N" : (used[uid] && used[uid][team]) ? "X" : resultFor(gw, team);
    }
    if (!f.matches.every(settled) || missing) { pendingGw = gw; break; }
    for (const uid of alive) { const t = pickOf(uid, gw); if (t) (used[uid] = used[uid] || {})[t] = gw; }
    const survivors = [...alive].filter(uid => res[uid] === "W" || res[uid] === "P");
    for (const uid of alive) if (!survivors.includes(uid)) out[uid] = { gw, team: pickOf(uid, gw) || null, res: res[uid] };
    // Everyone still in went out together: a rollover. The game ends with no winner and the pot rolls over.
    if (survivors.length === 0 && alive.size > 0) { rollover = gw; alive = new Set(); break; }
    alive = new Set(survivors);
    if (alive.size === 1 && Object.keys(S.players).length > 1) { winner = [...alive][0]; break; }
  }
  let pickGw = null;
  if (!winner && !rollover) for (let gw = sg; gw <= 38; gw++) { const dl = deadline(gw); if (dl && now < dl.getTime()) { pickGw = gw; break; } }
  let liveGw = null;
  for (let gw = 38; gw >= sg; gw--) { const dl = deadline(gw); if (dl && now >= dl.getTime()) { liveGw = gw; break; } }
  if (!winner && !pickGw && alive.size > 1 && liveGw === 38 && fx(38) && fx(38).matches.every(settled)) winner = "joint";
  const joinOpen = !!(deadline(sg) && now < deadline(sg).getTime());
  // The next gameweek opens for picks only once the one before it is finished, so nobody picks while they might still go out.
  // Games moved to after the next deadline don't hold it up.
  let pickOpen = !!pickGw, waitGw = null, waitLast = null;
  if (pickGw && pickGw > sg && fx(pickGw - 1)) {
    const dl = deadline(pickGw).getTime();
    const blocking = fx(pickGw - 1).matches.filter(m => !settled(m) && Date.parse(m.ko) < dl).sort((a, b) => Date.parse(b.ko) - Date.parse(a.ko));
    if (blocking.length) { pickOpen = false; waitGw = pickGw - 1; waitLast = blocking[0]; }
  }
  return { alive, out, rollover, winner, pendingGw, pickGw, pickOpen, waitGw, waitLast, liveGw, joinOpen };
}
function usedTeams(beforeGw) {
  const used = {};
  for (const [gw, t] of Object.entries(S.mine)) if (+gw < beforeGw && +gw >= startGw()) used[t] = +gw;
  return used;
}

/* ---------- Background work: read revealed picks, keep the "still in" list current ---------- */
const fetching = new Set(), retryAt = {};
function fetchReveals() {
  if (!db || !me()) return;
  for (let gw = startGw(); gw <= 38; gw++) {
    if (!deadline(gw)) continue;
    if (!revealedFor(gw)) break;
    for (const uid of Object.keys(S.players)) {
      if (uid === me() || !sub(uid, gw)) continue;
      const k = gid(gw) + "_" + uid;
      if (k in S.rev || fetching.has(k) || (retryAt[k] && Date.now() < retryAt[k])) continue;
      fetching.add(k);
      readPick(k).then(team => { S.rev[k] = team; render(); })
        .catch(() => { retryAt[k] = Date.now() + 4000; setTimeout(render, 4500); })
        .finally(() => fetching.delete(k));
    }
  }
}
/* Revealed picks are read with a direct request rather than over the live connection, which can lag behind the deadline. */
async function readPick(k) {
  const tok = await auth.currentUser.getIdToken();
  const host = emulator ? "http://127.0.0.1:8080" : "https://firestore.googleapis.com";
  const project = configured ? firebaseConfig.projectId : "demo-lms";
  const r = await fetch(`${host}/v1/projects/${project}/databases/(default)/documents/picks/${encodeURIComponent(k)}`, { headers: { Authorization: "Bearer " + tok } });
  if (!r.ok) throw new Error("pick " + r.status);
  const j = await r.json();
  return j.fields && j.fields.team ? j.fields.team.stringValue : null;
}
let syncing = false;
async function syncAlive(C) {
  if (!isOrganiser() || syncing || !S.loaded.players) return;
  const want = [...C.alive].sort(), have = [...((S.game && S.game.alive) || [])].sort();
  if (JSON.stringify(want) === JSON.stringify(have)) return;
  syncing = true;
  try { await updateDoc(doc(db, "game", "main"), { alive: want }); } catch (e) { console.warn("sync", e); }
  syncing = false;
}

/* ---------- Render ---------- */
function route() { const h = (location.hash || "#week").slice(1); return ["week", "players", "previous", "rules", "admin"].includes(h) ? h : "week"; }
let lastC = null;
let deadlineTimer = null;
function scheduleDeadlineRender() {
  // Redraw right after the next deadline so picks show and lock on time.
  const now = Date.now();
  const next = Object.keys(S.fixtures).map(g => deadline(+g)).filter(d => d && d.getTime() > now).sort((a, b) => a - b)[0];
  clearTimeout(deadlineTimer);
  if (next && next.getTime() - now < 86400000) deadlineTimer = setTimeout(render, next.getTime() - now + 1500);
}
/* Everything the standings depend on has arrived. Until then nobody is shown as in, out or a winner,
   and the organiser's page saves nothing, so a half-loaded page can't get it wrong. */
const ready = () => !!(S.gameLoaded && S.loaded.fixtures && S.loaded.players && S.loaded.rounds && S.authReady && (!me() || S.loaded.mine));
function render() {
  const C = compute(); lastC = C;
  scheduleDeadlineRender();
  document.getElementById("nav-admin").hidden = !isOrganiser();
  document.getElementById("menu-sign-out").hidden = !me();
  document.querySelectorAll("#nav a").forEach(a => a.setAttribute("aria-current", a.getAttribute("href") === "#" + route() ? "page" : "false"));
  document.getElementById("menu-btn").classList.toggle("current", ["previous", "rules", "admin"].includes(route()));
  const main = document.getElementById("main");
  if (db && !ready()) return;
  renderHero(C);
  renderBand(C);
  if (!db) { main.innerHTML = `<div class="card"><h2>Almost ready</h2><p class="lead">This site isn't connected to its Firebase project yet. Add the project's settings to firebase-config.js, then reload.</p></div>`; return; }
  if (!S.game) { main.innerHTML = setupView(); return; }
  const r = route();
  if (r === "admin" && isOrganiser()) main.innerHTML = adminView(C);
  else if (r === "players") main.innerHTML = playersView(C);
  else if (r === "rules") main.innerHTML = rulesView(C);
  else if (r === "previous") main.innerHTML = previousView(C);
  else main.innerHTML = weekView(C);
  fetchReveals();
  syncAlive(C);
}

function countdownHTML(dl) { return `<div class="count" data-deadline="${dl.getTime()}"></div>`; }
function tick() {
  document.querySelectorAll("[data-deadline]").forEach(el => {
    let s = Math.max(0, Math.floor((+el.dataset.deadline - Date.now()) / 1000));
    const d = Math.floor(s / 86400); s %= 86400; const h = Math.floor(s / 3600); s %= 3600; const m = Math.floor(s / 60); s %= 60;
    el.innerHTML = [[d, "days"], [h, "hrs"], [m, "mins"], [s, "secs"]].map(([v, l]) => `<div><b>${String(v).padStart(2, "0")}</b><span>${l}</span></div>`).join("");
  });
}

function myStatus(C) {
  if (!me() || !S.players[me()]) return "";
  if (C.winner && C.winner === me()) return `<span class="pill in">You won!</span>`;
  if (C.rollover) return `<span class="pill out">Rollover · GW${C.rollover}</span>`;
  if (C.out[me()]) return `<span class="pill out">You're out · GW${C.out[me()].gw}</span>`;
  return `<span class="pill in">You're still in</span>`;
}

function renderHero(C) {
  const t = document.getElementById("hero-title"), subEl = document.getElementById("hero-sub"), row = document.getElementById("hero-row"), eb = document.getElementById("hero-eyebrow");
  if (!db || (S.gameLoaded && !S.game)) { t.textContent = "Last Man Standing"; subEl.textContent = ""; row.innerHTML = ""; eb.textContent = ""; return; }
  if (!S.loaded.fixtures || !S.gameLoaded) return;
  const np = Object.keys(S.players).length;
  eb.textContent = `${np} ${np === 1 ? "player" : "players"} · ${C.alive.size} still in`;
  if (C.winner) {
    t.textContent = C.winner === "joint" ? "Joint winners" : `${nameOf(C.winner)} wins`;
    subEl.innerHTML = `<span class="hl">${C.winner === "joint" ? "Season over" : "Last one standing"}</span>`;
    row.innerHTML = ""; return;
  }
  if (C.rollover) {
    t.textContent = "Rollover";
    subEl.innerHTML = `<span class="hl">Everyone went out in Gameweek ${C.rollover}</span>`;
    row.innerHTML = ""; return;
  }
  if (C.pickGw && !C.pickOpen) {
    t.textContent = "Picks open soon";
    subEl.innerHTML = `<span class="hl">When Gameweek ${C.waitGw} finishes</span>`;
    row.innerHTML = "";
  } else if (C.pickGw) {
    const dl = deadline(C.pickGw);
    t.textContent = "Lock in by";
    subEl.innerHTML = `<span class="hl">${esc(fmtShort(dl))}</span>`;
    row.innerHTML = countdownHTML(dl);
    tick();
  } else { t.textContent = "Season over"; subEl.textContent = "No more gameweeks"; row.innerHTML = ""; }
}

const G_ICON = `<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;
const signInButton = label => `<button class="btn signin" id="sign-in" type="button">${G_ICON}${esc(label)}</button>`;

function setupView() {
  if (!me()) return `<div class="card"><h2>This game isn't set up yet</h2><p class="lead">If you're the organiser, sign in above to set it up. Everyone else, check back once it's ready.</p></div>`;
  return `<div class="card"><h2>Set up the game</h2>
    <p class="lead">You'll become the organiser. This loads the 2026/27 Premier League fixtures and opens the game for people to join. Only do this once.</p>
    <div class="row"><button class="btn" id="setup">Set up the game</button></div></div>`;
}

function bandHTML(C) {
  if (!db || !S.authReady || !S.gameLoaded) return "";
  const dl = S.game ? deadline(startGw()) : null;
  if (!me()) return `<h2>Sign in to play</h2>
    <p>Pick one Premier League team each week. Win and you're through, lose and you're out. Last one standing wins.</p>
    ${signInButton("Sign in with Google")}`;
  if (!S.game || S.players[me()] || !C.joinOpen) return "";
  return `<h2>Have you paid?</h2>
    <p>Join before ${esc(fmtShort(dl))}. The game starts in Gameweek ${startGw()}.</p>
    <form id="join-form">
      <label for="nick">Your name in the game</label>
      <div class="join-row"><input type="text" id="nick" maxlength="24" placeholder="e.g. Big Dave" value="${esc(S.nick)}" required>
      <button class="btn" type="submit" ${S.busy ? "disabled" : ""}>Join the game</button></div>
    </form>`;
}
function renderBand(C) {
  const band = document.getElementById("band"), inner = document.getElementById("band-inner");
  const html = bandHTML(C);
  band.hidden = !html;
  if (inner.dataset.html !== html) {
    const focused = document.activeElement && document.activeElement.id === "nick";
    inner.innerHTML = html; inner.dataset.html = html;
    if (focused) { const n = document.getElementById("nick"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }
  }
}

function fixturesList(gw, opts) {
  const f = fx(gw); if (!f) return `<p class="muted">No fixtures found for this gameweek.</p>`;
  const used = opts.used || {}, sel = opts.sel, pickable = opts.pickable;
  const days = {};
  for (const m of [...f.matches].sort((a, b) => Date.parse(a.ko) - Date.parse(b.ko))) { const k = fmtDay(new Date(m.ko)); (days[k] = days[k] || []).push(m); }
  return Object.entries(days).map(([day, ms]) => `<div class="day"><h3>${esc(day)}</h3><div class="fixtures">${ms.map(m => {
    const ko = new Date(m.ko);
    const mid = m.pp ? `<div><div class="ko">P–P</div><small>Postponed</small></div>` :
      (num(m.hs) && num(m.as)) ? `<div><div class="score">${m.hs}–${m.as}</div><small>Full time</small></div>` : `<div><div class="ko">${fmtTime(ko)}</div><small>Kick-off</small></div>`;
    const side = (c, cls) => {
      const usedGw = used[c];
      const note = usedGw ? `Used GW${usedGw}` : cls === "home" ? "Home" : "Away";
      if (!pickable) return `<div class="team ${cls}">${crest(c)}<span class="nm">${esc(tname(c))}<small>${cls === "home" ? "Home" : "Away"}</small></span></div>`;
      return `<button class="team ${cls}" data-pick="${c}" aria-pressed="${sel === c}" ${usedGw ? "disabled" : ""} aria-label="Pick ${esc(tname(c))}${usedGw ? ", already used" : ""}">${crest(c)}<span class="nm">${esc(tname(c))}<small>${note}</small></span></button>`;
    };
    return `<div class="fx">${side(m.h, "home")}<div class="mid">${mid}</div>${side(m.a, "away")}</div>`;
  }).join("")}</div></div>`).join("");
}

function picksPanel(gw, C, live) {
  const shown = revealedFor(gw);
  const contenders = Object.keys(S.players).filter(uid => !C.out[uid] || C.out[uid].gw >= gw);
  const picked = contenders.filter(uid => sub(uid, gw)).length;
  const rows = contenders.map(uid => {
    const team = shown ? pickOf(uid, gw) : null;
    let right, status = "";
    if (shown && team) {
      const r = resultFor(gw, team), m = matchFor(gw, team);
      const score = m && num(m.hs) ? ` ${m.hs}–${m.as}` : "";
      right = `<span class="chip ${r === "?" ? "" : r}">${crest(team, true)}${esc(tname(team))}${live ? ` · ${RES_LABEL[r]}${score}` : ""}</span>`;
      if (live) status = ["L", "D", "N", "X"].includes(r) ? "out" : (r === "W" || r === "P") ? "through" : "";
    } else if (sub(uid, gw)) right = shown ? `<span class="pill wait">Loading…</span>` : `<span class="pill in">Picked</span>`;
    else { right = shown ? `<span class="pill out">No pick</span>` : `<span class="pill neutral">Waiting</span>`; if (live && shown && team === null) status = "out"; }
    const badge = status === "out" ? `<span class="badge-out">Out</span>` : status === "through" ? `<span class="badge-through">Through</span>` : "";
    return { status, html: `<div class="prow${status === "out" ? " knocked" : ""}"><div class="who">${badge}${esc(nameOf(uid))}${uid === me() ? " <small>You</small>" : ""}</div>${right}</div>` };
  }).sort((a, b) => (a.status === "out") - (b.status === "out")).map(x => x.html).join("");
  return `<div class="card">
    <div class="head-row"><div><h2>${live ? `Gameweek ${gw} picks` : "Who's picked"}</h2>
    <p class="lead">${shown ? "Picks are locked. Results come in automatically after each game." : `${picked} of ${contenders.length} players have picked. Everyone's team stays hidden until the deadline.`}</p></div></div>
    <div class="plist">${rows || `<div class="empty"><b>No players yet</b>Send your mates the link so they can join.</div>`}</div>
  </div>`;
}

function weekView(C) {
  let h = "";
  h += endCards(C);
  if (me() && !S.players[me()] && !C.joinOpen) h += `<div class="card"><h2>Entries are closed</h2><p class="lead">This game started in Gameweek ${startGw()}. You can still follow along.</p></div>`;
  const player = me() && S.players[me()];
  const beforePick = h.length;
  if (C.pickGw && !C.winner) {
    const gw = C.pickGw;
    const mine = S.mine[gw] || null;
    const revealed = revealedFor(gw);
    const isOut = player && C.out[me()];
    const stillListed = ((S.game && S.game.alive) || []).includes(me());
    const canPick = player && !isOut && stillListed && !revealed && C.pickOpen;
    if (S.sel == null || !canPick) S.sel = mine;
    const used = usedTeams(gw);
    let lead;
    if (!player) lead = "Here are this week's fixtures.";
    else if (isOut) lead = "Here are this week's fixtures.";
    else if (revealed) lead = mine ? `Your pick is locked: ${tname(mine)}.` : "Picks are locked for this gameweek.";
    else if (!C.pickOpen) lead = `Picks open once every Gameweek ${C.waitGw} result is in. The last game is ${tname(C.waitLast.h)} v ${tname(C.waitLast.a)}, ${fmtShort(new Date(C.waitLast.ko))}.`;
    else lead = mine ? `You've picked ${tname(mine)}. You can change it as often as you like until the deadline.` : "Tap the team you think will win. Teams you've already used are crossed out.";
    const count = Object.keys(used).length + (mine && !used[mine] ? 1 : 0);
    h += `<div class="card"><div class="head-row"><div>${player ? `<div class="chips" style="margin-bottom:18px">${myStatus(C)}<span class="pill neutral">${count} of 20 teams used</span></div>` : ""}<h2>Gameweek ${gw} fixtures</h2><p class="lead">${esc(lead)}</p></div></div>
      ${fixturesList(gw, { used: player ? used : {}, sel: S.sel, pickable: canPick })}
      ${canPick ? `<div class="pickbar"><div class="pickbar-in"><div>${S.sel ? `Your pick<br><strong>${esc(tname(S.sel))}</strong>` : "No team selected yet"}</div>
        <button class="btn" id="lock" ${!S.sel || S.sel === mine || S.busy ? "disabled" : ""}>${S.busy ? "Saving…" : S.sel && S.sel === mine ? "Pick saved" : mine ? "Change pick" : "Lock in pick"}</button></div></div>` : ""}
    </div>`;
    if (Object.keys(S.players).length && C.pickOpen) h += picksPanel(gw, C, false);
  }
  const pickPart = h.slice(beforePick); h = h.slice(0, beforePick);
  // A gameweek still being played stays here; once every result is in it moves to Previous weeks.
  // While the next gameweek is waiting to open, the gameweek being played comes first.
  if (C.pickOpen) h += pickPart;
  if (inPlay(C)) {
    h += picksPanel(C.liveGw, C, true);
    h += `<div class="card"><h2>Gameweek ${C.liveGw} scores</h2>${fixturesList(C.liveGw, { pickable: false })}</div>`;
  }
  if (!C.pickOpen) h += pickPart;
  const done = finishedGws(C);
  if (done.length) h += `<p class="more-link"><a href="#previous">See previous weeks (${done.length})</a></p>`;
  return h;
}
const inPlay = C => !!(C.liveGw && C.liveGw >= startGw() && fx(C.liveGw) && !fx(C.liveGw).matches.every(settled));
/* Gameweeks of this game whose deadline has passed and whose results are all in, newest first. */
function finishedGws(C) {
  const out = [];
  for (let gw = startGw(); gw <= (C.liveGw || 0); gw++) if (fx(gw) && fx(gw).matches.every(settled)) out.push(gw);
  return out.reverse();
}
function previousView(C) {
  const done = finishedGws(C);
  if (!done.length) return `<div class="card"><h2>Previous weeks</h2><p class="lead">Finished gameweeks appear here once every result is in.${inPlay(C) ? ` Gameweek ${C.liveGw} is still being played: follow it on This week.` : ""}</p></div>`;
  return done.map(gw => picksPanel(gw, C, true).replace(/<\/div>\s*$/, "") + `
    <details class="scores"><summary>Gameweek ${gw} scores</summary>${fixturesList(gw, { pickable: false })}</details></div>`).join("");
}

/* What knocked a player out, in words: "Man United lost 0–1 in Gameweek 12". */
function outReason(o) {
  if (!o.team) return `You didn't make a pick in Gameweek ${o.gw}`;
  if (o.res === "X") return `You'd already used ${tname(o.team)} before Gameweek ${o.gw}`;
  const m = matchFor(o.gw, o.team), score = m && num(m.hs) ? ` ${m.hs}–${m.as}` : "";
  return `${tname(o.team)} ${o.res === "D" ? "drew" : "lost"}${score} in Gameweek ${o.gw}`;
}
/* The big moments at the top of This week: a win, a rollover, or going out. */
let celebrated = false;
function endCards(C) {
  const gwsPlayed = C.winner && C.winner !== "joint" ? Object.keys(S.players).reduce((n, u) => Math.max(n, C.out[u] ? C.out[u].gw : 0), 0) - startGw() + 1 : 0;
  if (C.winner && C.winner === me()) {
    if (!celebrated) { celebrated = true; setTimeout(confetti, 300); }
    return `<div class="card big-moment won"><div class="emoji" aria-hidden="true">🏆</div><h2>You won!</h2>
      <p class="lead">You're the last one standing${gwsPlayed > 0 ? ` after ${gwsPlayed} gameweek${gwsPlayed === 1 ? "" : "s"}` : ""}. Time to collect the pot.</p>
      <button class="btn" type="button" data-action="confetti">Celebrate again</button></div>`;
  }
  if (C.winner === "joint") return `<div class="card big-moment"><h2>Joint winners</h2><p class="lead">The season ran out with more than one player standing. The organiser will sort out the pot.</p></div>`;
  if (C.winner) return `<div class="card big-moment"><h2>${esc(nameOf(C.winner))} is the last one standing</h2><p class="lead">Congratulations to ${esc(nameOf(C.winner))}. The organiser will start the next game soon.</p></div>`;
  if (C.rollover) return `<div class="card big-moment rollover"><div class="emoji" aria-hidden="true">🔄</div><h2>It's a rollover</h2>
      <p class="lead">Everyone still in went out in Gameweek ${C.rollover}, so there's no winner this time and the pot rolls over to the next game.</p>
      <p class="lead"><b>Pay again to join the next game.</b> ${isOrganiser() ? "Start it when you're ready, and everyone can join again." : "The organiser will open entries soon."}</p>
      ${isOrganiser() ? `<a class="btn" href="#admin">Start the next game</a>` : ""}</div>`;
  const o = me() && C.out[me()];
  if (o) return `<div class="card big-moment sorry"><h2>Better luck next time</h2>
      <p class="lead">${esc(outReason(o))}, so you're out of this game. You can still follow how everyone else gets on.</p></div>`;
  return "";
}
/* A short burst of confetti. Skipped for people who prefer reduced motion. */
function confetti() {
  if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const c = document.createElement("canvas"); c.className = "confetti"; document.body.appendChild(c);
  const ctx = c.getContext("2d"), dpr = window.devicePixelRatio || 1;
  const size = () => { c.width = innerWidth * dpr; c.height = innerHeight * dpr; };
  size(); addEventListener("resize", size);
  const colours = ["#0070E0", "#60CDFF", "#FFD43B", "#FFFFFF", "#80C8F8", "#000000"];
  const bits = Array.from({ length: 160 }, () => ({
    x: Math.random() * innerWidth, y: -20 - Math.random() * innerHeight * 0.6, w: 6 + Math.random() * 6, h: 8 + Math.random() * 8,
    vx: -2 + Math.random() * 4, vy: 2 + Math.random() * 3.5, r: Math.random() * Math.PI, vr: -0.2 + Math.random() * 0.4, col: colours[Math.floor(Math.random() * colours.length)]
  }));
  const start = performance.now();
  (function frame(t) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const b of bits) {
      b.x += b.vx; b.y += b.vy; b.vy += 0.03; b.r += b.vr;
      ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r); ctx.fillStyle = b.col; ctx.strokeStyle = "rgba(0,0,0,0.15)";
      ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h); ctx.restore();
    }
    if (t - start < 4500) requestAnimationFrame(frame); else { removeEventListener("resize", size); c.remove(); }
  })(start);
}

function playersView(C) {
  const ids = Object.keys(S.players);
  const sg = startGw(), last = C.liveGw || sg - 1;
  const sorted = ids.sort((a, b) => ((C.out[a] && C.out[a].gw) || 99) === ((C.out[b] && C.out[b].gw) || 99) ? nameOf(a).localeCompare(nameOf(b)) : ((C.out[b] && C.out[b].gw) || 99) - ((C.out[a] && C.out[a].gw) || 99));
  const rows = sorted.map(uid => {
    const o = C.out[uid];
    const chips = [];
    for (let gw = sg; gw <= last; gw++) {
      if (o && gw > o.gw) break;
      if (!revealedFor(gw)) continue;
      const team = pickOf(uid, gw);
      const r = o && o.gw === gw ? o.res : team ? resultFor(gw, team) : team === undefined ? "?" : "N";
      chips.push(`<span class="chip ${r === "?" ? "" : r}" title="${RES_LABEL[r]}"><span class="gw">GW${gw}</span>${team ? esc(team) : "—"}</span>`);
    }
    const status = C.winner === uid ? `<span class="pill in">Winner</span>` : o ? `<span class="pill out">Out GW${o.gw}</span>` : `<span class="pill in">Still in</span>`;
    const why = o ? (o.res === "X" ? `Reused ${tname(o.team)} in GW${o.gw}` : `${o.team ? tname(o.team) + " " + RES_LABEL[o.res].toLowerCase() : "Didn't pick"} in GW${o.gw}`) : `${chips.length} gameweek${chips.length === 1 ? "" : "s"} survived`;
    return `<div class="prow ${o ? "out" : ""}"><div class="who">${esc(nameOf(uid))}${uid === me() ? " (you)" : ""}<small>${esc(why)}</small></div><div class="chips">${chips.join("")}</div>${status}</div>`;
  }).join("");
  return `<div class="card">
    <h2>Players</h2>
    <div class="stats">
      <div class="stat"><b>${ids.length}</b><span>Entered</span></div>
      <div class="stat"><b>${C.alive.size}</b><span>Still standing</span></div>
      <div class="stat"><b>${Object.keys(C.out).length}</b><span>Knocked out</span></div>
      <div class="stat"><b>${C.pickGw || "–"}</b><span>Next gameweek</span></div>
    </div>
    ${C.pendingGw ? `<div class="notice warn">Gameweek ${C.pendingGw} isn't settled yet. The table updates once every result is in.</div>` : ""}
    <div class="plist">${rows || `<div class="empty"><b>No players yet</b>Send your mates the link so they can join.</div>`}</div>
  </div>`;
}

function rulesView() {
  const sg = startGw(), dl = deadline(sg);
  return `<div class="card rules"><h2>How it works</h2>
    <ol>
      <li>Join before ${dl ? esc(fmtShort(dl)) : "the first deadline"}. The game starts in Gameweek ${sg}.</li>
      <li>Every gameweek, pick one Premier League team to win.</li>
      <li>If your team wins, you're through to the next gameweek. A draw or a defeat knocks you out.</li>
      <li>You can only use each team once. Once you've picked a team, it's crossed out for the rest of the game.</li>
      <li>Picks for a gameweek open once every result from the gameweek before is in, and close ${DEADLINE_MINS} minutes before its first kick-off. No pick means you're out.</li>
      <li>You can change your pick as often as you like until the deadline. Nobody can see anyone's team, not even the organiser, until then. At the deadline, picks are locked and everyone's team is shown.</li>
      <li>If your team's match is postponed, you go through.</li>
      <li>If everyone still in goes out in the same week, it's a rollover: there's no winner, the pot rolls over, and everyone pays again to join the next game.</li>
      <li>The last player standing wins.</li>
    </ol>
    <p class="lead" style="margin-top:20px">Kick-off times are UK time. Fixtures can move for TV, so check back before the deadline.</p>
    ${me() ? `<div class="who-bar">Signed in as ${esc(S.user.email || S.user.displayName || "you")} <button class="linkbtn" data-action="sign-out" type="button">Sign out</button></div>` : `<div class="row">${signInButton("Sign in with Google")}</div>`}
  </div>`;
}

function adminView(C) {
  const sg = startGw();
  const gws = Object.keys(S.fixtures).map(Number).sort((a, b) => a - b);
  const gw = S.adminGw || C.pendingGw || C.liveGw || C.pickGw || sg;
  const f = fx(gw);
  const opts = gws.map(g => `<option value="${g}" ${g === gw ? "selected" : ""}>Gameweek ${g}</option>`).join("");
  const rows = f ? [...f.matches].sort((a, b) => Date.parse(a.ko) - Date.parse(b.ko)).map(m => {
    const d = S.draft[m.id] || { hs: num(m.hs) ? m.hs : "", as: num(m.as) ? m.as : "", pp: !!m.pp };
    return `<div class="admin-fx"><span class="h">${esc(tname(m.h))}</span><input type="number" inputmode="numeric" min="0" max="20" id="hs-${m.id}" data-m="${m.id}" data-k="hs" value="${esc(d.hs)}" aria-label="${esc(tname(m.h))} goals"><span>–</span><input type="number" inputmode="numeric" min="0" max="20" id="as-${m.id}" data-m="${m.id}" data-k="as" value="${esc(d.as)}" aria-label="${esc(tname(m.a))} goals"><span class="a">${esc(tname(m.a))}</span><label><input type="checkbox" id="pp-${m.id}" data-m="${m.id}" data-k="pp" ${d.pp ? "checked" : ""}> Postponed</label></div>`;
  }).join("") : "";
  const futureGws = gws.filter(g => deadline(g) && Date.now() < deadline(g).getTime());
  const newOpts = futureGws.map((g, i) => `<option value="${g}" ${i === 0 ? "selected" : ""}>Gameweek ${g} · join by ${esc(fmtShort(deadline(g)))}</option>`).join("");
  const startOpts = futureGws.map(g => `<option value="${g}" ${g === sg ? "selected" : ""}>Gameweek ${g}</option>`).join("");
  const pl = Object.keys(S.players).map(uid => `<div class="prow"><div class="who">${esc(nameOf(uid))}${uid === me() ? " (you)" : ""}<small>${C.pickGw && sub(uid, C.pickGw) ? "Picked this week" : "Not picked this week"}</small></div>${uid !== me() ? `<button class="btn danger small" data-remove="${esc(uid)}">Remove</button>` : ""}</div>`).join("");
  return `<div class="card">
    <h2>Enter results</h2>
    <p class="lead">Type the full-time scores. Players are knocked out once every match in the gameweek has a score or is marked postponed.</p>
    <div class="row"><div class="field"><label for="admin-gw">Gameweek</label><select id="admin-gw">${opts}</select></div></div>
    <div style="margin-top:12px">${rows}</div>
    <div class="row"><button class="btn" id="save-results">Save results</button></div>
  </div>
  <div class="card">
    <h2>Game settings</h2>
    <p class="lead">Players can join until the deadline of the starting gameweek. Move the start later if you need more time to sign people up.</p>
    ${C.joinOpen && startOpts ? `<div class="row"><div class="field"><label for="start-gw">Starting gameweek</label><select id="start-gw">${startOpts}</select></div><button class="btn ghost" id="save-start">Save starting gameweek</button></div>` : `<p class="muted">The game has started in Gameweek ${sg}. To change the start, start a new game.</p>`}
    <div class="notice neutral">Picks are sealed. Not even you can see anyone's team until the deadline.</div>
  </div>
  <div class="card">
    <h2>Start a new game</h2>
    <p class="lead">Removes every player and every pick so people can join from scratch. Fixtures and scores you've entered stay.</p>
    ${newOpts ? `<div class="row"><div class="field" style="flex:1 1 260px"><label for="new-gw">New game starts in</label><select id="new-gw">${newOpts}</select></div><button class="btn danger" id="new-game">Start a new game</button></div>` : `<p class="muted">There are no gameweeks left this season to start a new game in.</p>`}
  </div>
  <div class="card"><h2>Players</h2><div class="plist">${pl || `<p class="muted">Nobody has joined yet.</p>`}</div></div>`;
}

/* ---------- Actions ---------- */
let toastT;
function toast(msg) { const t = document.getElementById("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3500); }
function writeErr(e) {
  console.warn(e);
  if (e && e.code === "permission-denied") toast("That isn't allowed right now. The deadline may have passed or picks may already be locked.");
  else toast("That didn't save. Check your connection and try again.");
}

async function signIn() {
  if (emulator) {
    const name = prompt("Test player name") || "Tester";
    const id = name.toLowerCase().replace(/[^a-z0-9]/g, "") || "tester";
    return signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: id, email: id + "@example.com", name, email_verified: true })));
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    if (e && (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment")) return signInWithRedirect(auth, provider);
    if (e && e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") toast("Sign-in didn't work. Try again.");
  }
}

async function setupGame() {
  S.busy = true;
  try {
    const res = await fetch("fixtures.json"); const data = await res.json();
    const now = Date.now();
    const first = data.gameweeks.find(g => Math.min(...g.matches.map(m => Date.parse(m.ko))) - DEADLINE_MINS * 60000 > now);
    await setDoc(doc(db, "game", "main"), { organiser: me(), startGw: first ? first.gw : 38, alive: [], season: data.season });
    const b = writeBatch(db);
    for (const g of data.gameweeks) {
      const dl = Math.min(...g.matches.map(m => Date.parse(m.ko))) - DEADLINE_MINS * 60000;
      b.set(doc(db, "fixtures", gid(g.gw)), { gw: g.gw, matches: g.matches, deadline: Timestamp.fromMillis(dl) });
    }
    await b.commit();
    toast("Game set up. Send your mates the link.");
  } catch (e) { writeErr(e); }
  S.busy = false; render();
}

document.addEventListener("click", async e => {
  if (e.target.closest("#sign-in")) { signIn(); return; }
  if (e.target.closest('[data-action="confetti"]')) { confetti(); return; }
  const menuBtn = e.target.closest("#menu-btn");
  if (menuBtn) { setMenu(menuBtn.getAttribute("aria-expanded") !== "true"); return; }
  if (!e.target.closest("#menu-list")) setMenu(false);
  if (e.target.closest('[data-action="sign-out"]')) { setMenu(false); await signOut(auth); location.hash = "#week"; return; }
  if (e.target.closest("#setup")) { if (!S.busy) setupGame(); return; }
  const pick = e.target.closest("[data-pick]");
  if (pick && !pick.disabled) { S.sel = pick.dataset.pick; render(); return; }
  if (e.target.closest("#lock")) {
    const C = compute(), gw = C.pickGw, team = S.sel;
    if (!gw || !team || S.busy) return;
    if (usedTeams(gw)[team]) { toast(`You've already used ${tname(team)}.`); return; }
    S.busy = true; render();
    try {
      const b = writeBatch(db);
      b.set(doc(db, "picks", gid(gw) + "_" + me()), { uid: me(), g: gid(gw), team, at: serverTimestamp(), dl: fx(gw).deadline });
      b.set(doc(db, "rounds", gid(gw)), { submitted: { [me()]: true } }, { merge: true });
      await b.commit();
      toast(`Locked in: ${tname(team)}`);
    } catch (err) { writeErr(err); }
    S.busy = false; render(); return;
  }
  const rm = e.target.closest("[data-remove]");
  if (rm) {
    if (rm.dataset.confirm !== "1") { rm.dataset.confirm = "1"; rm.textContent = "Tap again to remove"; return; }
    try {
      const b = writeBatch(db);
      b.delete(doc(db, "players", rm.dataset.remove));
      b.update(doc(db, "game", "main"), { alive: arrayRemove(rm.dataset.remove) });
      await b.commit(); toast("Player removed");
    } catch (err) { writeErr(err); }
    return;
  }
  if (e.target.closest("#save-results")) {
    const C = compute(); const gw = S.adminGw || C.pendingGw || C.liveGw || C.pickGw || startGw();
    const f = fx(gw); if (!f) return;
    const matches = f.matches.map(m => {
      const d = S.draft[m.id]; if (!d) return m;
      const n = { ...m }; delete n.hs; delete n.as; delete n.pp;
      if (d.pp) n.pp = true;
      else if (d.hs !== "" && d.as !== "" && d.hs != null && d.as != null) { n.hs = +d.hs; n.as = +d.as; }
      return n;
    });
    try { await updateDoc(doc(db, "fixtures", gid(gw)), { matches }); S.draft = {}; toast(`Gameweek ${gw} results saved`); } catch (err) { writeErr(err); }
    return;
  }
  const ng = e.target.closest("#new-game");
  if (ng) {
    if (ng.dataset.confirm !== "1") { ng.dataset.confirm = "1"; ng.textContent = "Tap again to clear everyone"; return; }
    const v = +document.getElementById("new-gw").value;
    ng.disabled = true; ng.textContent = "Clearing…";
    try {
      const uids = new Set([...Object.keys(S.players), ...((S.game && S.game.alive) || [])]);
      for (const r of Object.values(S.rounds)) Object.keys(r.submitted || {}).forEach(u => uids.add(u));
      const ops = [];
      for (const uid of uids) for (let g = 1; g <= 38; g++) ops.push(b => b.delete(doc(db, "picks", gid(g) + "_" + uid)));
      for (let g = 1; g <= 38; g++) ops.push(b => b.delete(doc(db, "rounds", gid(g))));
      for (const uid of Object.keys(S.players)) ops.push(b => b.delete(doc(db, "players", uid)));
      for (let i = 0; i < ops.length; i += 450) { const b = writeBatch(db); ops.slice(i, i + 450).forEach(op => op(b)); await b.commit(); }
      await updateDoc(doc(db, "game", "main"), { alive: [], startGw: v });
      S.rev = {}; S.sel = null;
      toast(`New game ready. It starts in Gameweek ${v}.`);
    } catch (err) { writeErr(err); }
    render(); return;
  }
  if (e.target.closest("#save-start")) {
    const v = +document.getElementById("start-gw").value;
    try { await updateDoc(doc(db, "game", "main"), { startGw: v }); toast(`Game starts in Gameweek ${v}`); } catch (err) { writeErr(err); }
  }
});
document.addEventListener("input", e => {
  const el = e.target; if (el.id === "nick") { S.nick = el.value; return; }
  if (!el.dataset || !el.dataset.m) return;
  const f = Object.values(S.fixtures).find(x => x.matches.some(m => m.id === el.dataset.m));
  const m = f && f.matches.find(x => x.id === el.dataset.m);
  const d = S.draft[el.dataset.m] || { hs: m && num(m.hs) ? m.hs : "", as: m && num(m.as) ? m.as : "", pp: !!(m && m.pp) };
  d[el.dataset.k] = el.type === "checkbox" ? el.checked : el.value;
  S.draft[el.dataset.m] = d;
});
document.addEventListener("change", e => { if (e.target.id === "admin-gw") { S.adminGw = +e.target.value; S.draft = {}; render(); } });
document.addEventListener("submit", async e => {
  if (e.target.id !== "join-form") return;
  e.preventDefault();
  const nick = document.getElementById("nick").value.trim().slice(0, 24);
  if (!nick || S.busy) return;
  S.busy = true;
  try {
    const b = writeBatch(db);
    b.set(doc(db, "players", me()), { nick, joinedAt: serverTimestamp() });
    b.update(doc(db, "game", "main"), { alive: arrayUnion(me()) });
    await b.commit();
    toast(`Welcome to the game, ${nick}`);
  } catch (err) { writeErr(err); }
  S.busy = false; render();
});
function setMenu(open) {
  const btn = document.getElementById("menu-btn"), list = document.getElementById("menu-list");
  btn.setAttribute("aria-expanded", String(open)); list.hidden = !open;
}
document.addEventListener("keydown", e => { if (e.key === "Escape") setMenu(false); });
window.addEventListener("hashchange", () => { setMenu(false); render(); window.scrollTo(0, 0); });

/* ---------- Boot ---------- */
render();
setInterval(tick, 1000);
setInterval(() => { if (lastC) render(); }, 30000);
if (db) {
  const fail = what => e => { console.warn(what, e); };
  onSnapshot(doc(db, "game", "main"), s => { S.game = s.exists() ? s.data() : null; S.gameLoaded = true; render(); }, fail("game"));
  onSnapshot(collection(db, "fixtures"), s => {
    const f = {}; s.docs.forEach(d => { const v = d.data(); if (v && v.gw) f[v.gw] = v; });
    S.fixtures = f; S.loaded.fixtures = true; render();
  }, fail("fixtures"));
  onSnapshot(collection(db, "players"), s => { const p = {}; s.docs.forEach(d => p[d.id] = d.data()); S.players = p; S.loaded.players = true; render(); }, fail("players"));
  onSnapshot(collection(db, "rounds"), s => { const r = {}; s.docs.forEach(d => { const n = +d.id.slice(2); r[n] = d.data(); }); S.rounds = r; S.loaded.rounds = true; render(); }, fail("rounds"));
  let unsubMine = null;
  onAuthStateChanged(auth, u => {
    S.user = u; S.authReady = true; S.mine = {}; S.rev = {}; S.loaded.mine = !u;
    if (u && !S.nick) S.nick = (u.displayName || "").split(" ")[0] || "";
    if (unsubMine) { unsubMine(); unsubMine = null; }
    if (u) unsubMine = onSnapshot(query(collection(db, "picks"), where("uid", "==", u.uid)), s => {
      const m = {}; s.docs.forEach(d => { const v = d.data(); m[+String(v.g).slice(2)] = v.team; }); S.mine = m; S.loaded.mine = true; render();
    }, fail("my picks"));
    render();
  });
}
