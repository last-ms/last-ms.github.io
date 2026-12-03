// Preview-only stand-in for Firebase: an in-memory game with made-up players.
// Nothing here touches the real database or real Google accounts, and nothing is saved.

export class Timestamp {
  constructor(ms) { this.ms = ms; }
  static fromMillis(ms) { return new Timestamp(ms); }
  static now() { return new Timestamp(Date.now()); }
  toMillis() { return this.ms; }
}
const SENTINEL = Symbol("sentinel");
export const serverTimestamp = () => Timestamp.now();
export const arrayUnion = (...v) => ({ [SENTINEL]: "union", v });
export const arrayRemove = (...v) => ({ [SENTINEL]: "remove", v });

const store = new Map();
const listeners = new Set();
const clone = v => (v instanceof Timestamp ? v : Array.isArray(v) ? v.map(clone) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) : v);

/* ---------- Made-up game ---------- */
// ?as=new (default): signed out, game not started. ?as=in / ?as=out: you've played a week and survived / been knocked out.
const SCENARIO = ["in", "out", "won", "rollover", "playing"].includes(new URLSearchParams(location.search).get("as")) ? new URLSearchParams(location.search).get("as") : "new";
const DEADLINE_MINS = 60;
const fixturesReady = fetch("fixtures.json").then(r => r.json()).then(data => {
  const now = Date.now();
  let start = null;
  for (const g of data.gameweeks) {
    const dl = Math.min(...g.matches.map(m => Date.parse(m.ko))) - DEADLINE_MINS * 60000;
    store.set("fixtures/gw" + g.gw, { gw: g.gw, matches: g.matches, deadline: Timestamp.fromMillis(dl) });
    if (!start && dl > now) start = g.gw;
  }
  const people = { p_dave: "Big Dave", p_sarah: "Sarah", p_tom: "Tom", p_priya: "Priya" };
  for (const [uid, nick] of Object.entries(people)) store.set("players/" + uid, { nick, joinedAt: Timestamp.now() });
  if (SCENARIO === "new") {
    store.set("game/main", { organiser: "p_dave", startGw: start, alive: Object.keys(people), season: data.season });
    store.set("rounds/gw" + start, { submitted: { p_dave: true, p_sarah: true } });
  } else {
    // A game that started the gameweek before, with made-up results already in.
    const prev = start - 1, f = store.get("fixtures/gw" + prev);
    // Made-up results that work for whichever gameweek this lands on: each player picks the home
    // team of a different match, and that match's score gives the result the scenario needs.
    const want = {
      in:       { p_dave: "W", p_sarah: "W", p_tom: "L", p_priya: "D", p_you: "W" },
      out:      { p_dave: "W", p_sarah: "W", p_tom: "L", p_priya: "D", p_you: "L" },
      won:      { p_dave: "L", p_sarah: "D", p_tom: "L", p_priya: "D", p_you: "W" },
      rollover: { p_dave: "L", p_sarah: "D", p_tom: "L", p_priya: "D", p_you: "L" },
      playing:  { p_dave: "W", p_sarah: "W", p_tom: "L", p_priya: "D", p_you: "W" }
    }[SCENARIO];
    const SCORE = { W: [2, 0], D: [1, 1], L: [0, 1] };
    const matches = [...f.matches].sort((x, y) => Date.parse(x.ko) - Date.parse(y.ko));
    const picks = {}, result = {};
    Object.keys(want).forEach((uid, i) => { picks[uid] = matches[i].h; result[matches[i].h] = want[uid]; });
    f.matches = f.matches.map((m, i) => {
      // "Week in play": the last game of the week hasn't finished, so the next gameweek can't open yet.
      if (SCENARIO === "playing" && m === matches[matches.length - 1]) return { h: m.h, a: m.a, ko: m.ko, id: m.id };
      const sc = SCORE[result[m.h]] || [(i + 1) % 3, i % 2];
      return { ...m, hs: sc[0], as: sc[1] };
    });
    const submitted = {};
    for (const [uid, team] of Object.entries(picks)) { store.set(`picks/gw${prev}_${uid}`, { uid, g: "gw" + prev, team }); submitted[uid] = true; }
    store.set("players/p_you", { nick: "Joe", joinedAt: Timestamp.now() });
    store.set("rounds/gw" + prev, { submitted });
    store.set("rounds/gw" + start, { submitted: { p_dave: true } });
    const alive = { in: ["p_dave", "p_sarah", "p_you"], out: ["p_dave", "p_sarah"], won: ["p_you"], rollover: [], playing: ["p_dave", "p_sarah", "p_tom", "p_priya", "p_you"] }[SCENARIO];
    store.set("game/main", { organiser: "p_dave", startGw: prev, alive, season: data.season });
    auth.currentUser = YOU;
  }
  notify();
});

/* ---------- Firestore-like API ---------- */
export const getFirestore = () => ({});
export const connectFirestoreEmulator = () => {};
export const doc = (_db, ...segs) => { const path = segs.join("/"); return { kind: "doc", path, id: path.split("/").pop() }; };
export const collection = (_db, path) => ({ kind: "col", path });
export const where = (field, _op, value) => ({ field, value });
export const query = (col, w) => ({ kind: "query", path: col.path, where: w });

function docSnap(path) {
  const v = store.get(path);
  return { id: path.split("/").pop(), exists: () => v !== undefined, data: () => clone(v) };
}
function colSnap(ref) {
  const docs = [...store.keys()]
    .filter(k => k.startsWith(ref.path + "/") && k.split("/").length === ref.path.split("/").length + 1)
    .filter(k => !ref.where || (store.get(k) || {})[ref.where.field] === ref.where.value)
    .sort()
    .map(docSnap);
  return { docs, size: docs.length, empty: !docs.length };
}
function fire(l) { l.cb(l.ref.kind === "doc" ? docSnap(l.ref.path) : colSnap(l.ref)); }
function notify() { for (const l of listeners) fire(l); }
export function onSnapshot(ref, cb) {
  const l = { ref, cb }; listeners.add(l);
  fixturesReady.then(() => setTimeout(() => fire(l), 0));
  return () => listeners.delete(l);
}

function apply(old, data, merge) {
  const out = merge && old ? clone(old) : {};
  for (const [k, v] of Object.entries(data)) {
    if (v && v[SENTINEL] === "union") out[k] = [...new Set([...(out[k] || []), ...v.v])];
    else if (v && v[SENTINEL] === "remove") out[k] = (out[k] || []).filter(x => !v.v.includes(x));
    else if (merge && v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Timestamp)) out[k] = apply(out[k], v, true);
    else out[k] = clone(v);
  }
  return out;
}
const wait = () => new Promise(r => setTimeout(r, 250));
export async function setDoc(ref, data, opts) { await wait(); store.set(ref.path, apply(store.get(ref.path), data, opts && opts.merge)); notify(); }
export async function updateDoc(ref, data) { await wait(); store.set(ref.path, apply(store.get(ref.path), data, true)); notify(); }
export function writeBatch() {
  const ops = [];
  return {
    set(ref, data, opts) { ops.push(() => store.set(ref.path, apply(store.get(ref.path), data, opts && opts.merge))); },
    update(ref, data) { ops.push(() => store.set(ref.path, apply(store.get(ref.path), data, true))); },
    delete(ref) { ops.push(() => store.delete(ref.path)); },
    async commit() { await wait(); ops.forEach(f => f()); notify(); }
  };
}

/* ---------- Auth-like API ---------- */
const YOU = { uid: "p_you", displayName: "Joe Preview", email: "preview@example.com", getIdToken: async () => "" };
const auth = { currentUser: null, cbs: new Set() };
export const getAuth = () => auth;
export const connectAuthEmulator = () => {};
export class GoogleAuthProvider { setCustomParameters() {} static credential() { return {}; } }
export function onAuthStateChanged(a, cb) { a.cbs.add(cb); fixturesReady.then(() => setTimeout(() => cb(a.currentUser), 0)); return () => a.cbs.delete(cb); }
async function setUser(u) { await wait(); auth.currentUser = u; for (const cb of auth.cbs) cb(u); }
export const signInWithPopup = () => setUser(YOU);
// Revealed picks: readable once that gameweek's deadline has passed, like the real rules.
export async function previewReadPick(k) {
  const p = store.get("picks/" + k); if (!p) throw new Error("no pick");
  const f = store.get("fixtures/" + p.g);
  if (Date.now() < f.deadline.toMillis()) throw new Error("hidden");
  return p.team;
}
export const signInWithRedirect = signInWithPopup;
export const signInWithCredential = signInWithPopup;
export const signOut = () => setUser(null);
export const initializeApp = () => ({});
