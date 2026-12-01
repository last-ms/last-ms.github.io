// Keeps the game's fixtures in step with the official Premier League data (the free
// Fantasy Premier League feed): kick-off times, each gameweek's deadline, full-time
// scores and postponements. Runs on a schedule from GitHub Actions.
//
// Needs FIREBASE_SERVICE_ACCOUNT (the project's service account key, as JSON) unless
// FIRESTORE_EMULATOR_HOST is set for local testing. Optional: FPL_DIR, a folder holding
// bootstrap-static.json and fixtures.json to use instead of downloading them.
//
// Rules it follows:
// - A gameweek's deadline is 60 minutes before its first kick-off.
// - A deadline that has already passed is never moved: picks for that gameweek are locked.
// - Scores are written once a match is at full time. Organiser-entered scores are replaced
//   by the official ones when those arrive.
// - A match that leaves its gameweek in the official data is marked postponed (players
//   who picked that team go through). A rescheduled match that joins a gameweek is added.
import { readFile, writeFile } from "node:fs/promises";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

const DEADLINE_MINS = 60;
const FPL = "https://fantasy.premierleague.com/api";

async function load(name) {
  if (process.env.FPL_DIR) return JSON.parse(await readFile(`${process.env.FPL_DIR}/${name}.json`, "utf8"));
  const r = await fetch(`${FPL}/${name === "bootstrap-static" ? "bootstrap-static/" : "fixtures/"}`);
  if (!r.ok) throw new Error(`Premier League data: ${name} returned ${r.status}`);
  return r.json();
}

/** Official data → { gw: [{ h, a, ko, hs?, as? }] } using the game's three-letter team codes. */
export function officialGameweeks(bootstrap, fixtures) {
  const code = Object.fromEntries(bootstrap.teams.map(t => [t.id, t.short_name]));
  const byGw = {};
  for (const f of fixtures) {
    if (!f.event || !f.kickoff_time) continue; // postponed and not yet rescheduled
    const m = { h: code[f.team_h], a: code[f.team_a], ko: f.kickoff_time };
    if ((f.finished || f.finished_provisional) && Number.isFinite(f.team_h_score) && Number.isFinite(f.team_a_score)) {
      m.hs = f.team_h_score; m.as = f.team_a_score;
    }
    (byGw[f.event] = byGw[f.event] || []).push(m);
  }
  return byGw;
}

/** Merge one gameweek's official matches into the stored document. Returns the new document, or null if nothing changed. */
export function mergeGameweek(gw, stored, official, now = Date.now()) {
  const key = m => m.h + "-" + m.a;
  const old = (stored && stored.matches) || [];
  const offByKey = Object.fromEntries((official || []).map(m => [key(m), m]));
  const merged = [];
  for (const m of old) {
    const o = offByKey[key(m)];
    if (!o) { merged.push({ ...m, pp: true }); continue; } // left this gameweek: postponed
    const n = { ...m, ko: o.ko }; delete n.pp;
    if (Number.isFinite(o.hs)) { n.hs = o.hs; n.as = o.as; }
    merged.push(n); delete offByKey[key(m)];
  }
  for (const o of Object.values(offByKey)) merged.push({ ...o }); // rescheduled into this gameweek
  merged.sort((x, y) => Date.parse(x.ko) - Date.parse(y.ko) || x.h.localeCompare(y.h));
  merged.forEach((m, i) => { m.id = `${gw}-${i}`; });

  const playing = merged.filter(m => !m.pp);
  let deadline = stored && stored.deadline;
  const storedMs = deadline ? deadline.toMillis() : null;
  if (playing.length && !(storedMs !== null && storedMs <= now)) {
    const ms = Math.min(...playing.map(m => Date.parse(m.ko))) - DEADLINE_MINS * 60000;
    if (ms !== storedMs) deadline = Timestamp.fromMillis(ms);
  }
  const next = { gw, matches: merged, deadline };
  const same = stored && JSON.stringify(stored.matches) === JSON.stringify(merged) && storedMs === (deadline ? deadline.toMillis() : null);
  return same ? null : next;
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT) { console.log("FIREBASE_SERVICE_ACCOUNT isn't set, so there's nothing to update. Add it as a repository secret."); return; }
    initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  } else initializeApp({ projectId: process.env.GCLOUD_PROJECT || "last-man-standing-8ca8a" });
  const db = getFirestore();
  const [bootstrap, fixtures] = await Promise.all([load("bootstrap-static"), load("fixtures")]);
  const official = officialGameweeks(bootstrap, fixtures);

  const snap = await db.collection("fixtures").get();
  const stored = Object.fromEntries(snap.docs.map(d => [d.data().gw, d.data()]));
  if (!Object.keys(stored).length) { console.log("No game set up yet. Nothing to update."); return; }

  const batch = db.batch(); const changed = [];
  for (const gw of Object.keys(stored).map(Number).sort((a, b) => a - b)) {
    const next = mergeGameweek(gw, stored[gw], official[gw]);
    if (next) { batch.set(db.collection("fixtures").doc("gw" + gw), next); changed.push(gw); }
  }
  if (changed.length) await batch.commit();
  console.log(changed.length ? `Updated gameweek${changed.length > 1 ? "s" : ""} ${changed.join(", ")}.` : "Everything is already up to date.");

  // Keep the site's own copy of the season (used when setting up a new game) current too.
  if (process.env.FIXTURES_FILE) {
    const season = { season: "2026/27", gameweeks: Object.keys(official).map(Number).sort((a, b) => a - b).map(gw => ({ gw, matches: [...official[gw]].sort((x, y) => Date.parse(x.ko) - Date.parse(y.ko) || x.h.localeCompare(y.h)).map((m, i) => ({ ...m, id: `${gw}-${i}` })) })) };
    await writeFile(process.env.FIXTURES_FILE, JSON.stringify(season));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });
