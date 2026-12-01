// Security rule tests for the sealed-picks game. Run: cd test && npm test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, writeBatch, arrayUnion, Timestamp, serverTimestamp } from 'firebase/firestore';

let env;
const future = () => Timestamp.fromMillis(Date.now() + 86400000);
const past = () => Timestamp.fromMillis(Date.now() - 60000);
const db = uid => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'lms-test', firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 } });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const f = ctx.firestore();
    await setDoc(doc(f, 'fixtures/gw13'), { gw: 13, deadline: future(), matches: [] });
    await setDoc(doc(f, 'fixtures/gw12'), { gw: 12, deadline: past(), matches: [] });
  });
});

async function setupGame() {
  await assertSucceeds(setDoc(doc(db('org'), 'game/main'), { organiser: 'org', startGw: 13, alive: [] }));
}
async function join(uid, nick) {
  const f = db(uid); const b = writeBatch(f);
  b.set(doc(f, 'players/' + uid), { nick, joinedAt: serverTimestamp() });
  b.update(doc(f, 'game/main'), { alive: arrayUnion(uid) });
  return b.commit();
}
async function pick(uid, g, team) {
  const f = db(uid); const b = writeBatch(f);
  let dl = null;
  await env.withSecurityRulesDisabled(async c => { const s = await getDoc(doc(c.firestore(), 'fixtures/' + g)); dl = s.exists() ? s.data().deadline : null; });
  b.set(doc(f, `picks/${g}_${uid}`), { uid, g, team, at: serverTimestamp(), dl });
  b.set(doc(f, 'rounds/' + g), { submitted: { [uid]: true } }, { merge: true });
  return b.commit();
}

test('anyone can read fixtures, signed in or not', async () => {
  await assertSucceeds(getDoc(doc(db(null), 'fixtures/gw13')));
});

test('first person becomes organiser; nobody can take over', async () => {
  await setupGame();
  await assertFails(setDoc(doc(db('sneaky'), 'game/main'), { organiser: 'sneaky', startGw: 13, alive: [] }));
  await assertFails(updateDoc(doc(db('sneaky'), 'game/main'), { organiser: 'sneaky' }));
});

test('players can join before the first deadline but not after', async () => {
  await setupGame();
  await assertSucceeds(join('alice', 'Alice'));
  await assertFails(updateDoc(doc(db('bob'), 'game/main'), { alive: ['alice', 'bob', 'carl'] }));
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'game/main'), { startGw: 12 }));
  await assertFails(join('bob', 'Bob'));
});

test('a pick stays hidden from other players and the organiser until the deadline', async () => {
  await setupGame(); await join('alice', 'Alice'); await join('bob', 'Bob');
  await assertSucceeds(pick('alice', 'gw13', 'ARS'));
  await assertSucceeds(getDoc(doc(db('alice'), 'picks/gw13_alice')));
  await assertFails(getDoc(doc(db('bob'), 'picks/gw13_alice')));
  await assertFails(getDoc(doc(db('org'), 'picks/gw13_alice')));
  await assertFails(getDoc(doc(db(null), 'picks/gw13_alice')));
  // Everyone has picked, but picks stay hidden and can still be changed.
  await assertSucceeds(pick('bob', 'gw13', 'CHE'));
  await assertFails(getDoc(doc(db('bob'), 'picks/gw13_alice')));
  await assertFails(getDoc(doc(db('alice'), 'picks/gw13_bob')));
  await assertSucceeds(pick('alice', 'gw13', 'LIV'));
  await assertSucceeds(pick('alice', 'gw13', 'MCI'));
  // Deadline passes: picks are visible to everyone and locked.
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'fixtures/gw13'), { deadline: past() }));
  const seen = await assertSucceeds(getDoc(doc(db('bob'), 'picks/gw13_alice')));
  assert.equal(seen.data().team, 'MCI');
  await assertSucceeds(getDoc(doc(db('org'), 'picks/gw13_bob')));
  await assertFails(pick('alice', 'gw13', 'ARS'));
});

test('picks are revealed and locked once the deadline passes', async () => {
  await setupGame(); await join('alice', 'Alice'); await join('bob', 'Bob');
  await assertSucceeds(pick('alice', 'gw13', 'ARS'));
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'fixtures/gw13'), { deadline: past() }));
  await assertSucceeds(getDoc(doc(db('bob'), 'picks/gw13_alice')));
  await assertFails(pick('bob', 'gw13', 'CHE'));
});

test('nobody can pick for someone else or mark someone else as picked', async () => {
  await setupGame(); await join('alice', 'Alice'); await join('bob', 'Bob');
  const f = db('bob');
  await assertFails(setDoc(doc(f, 'picks/gw13_alice'), { uid: 'alice', g: 'gw13', team: 'ARS', at: serverTimestamp() }));
  await assertFails(setDoc(doc(f, 'picks/gw13_alice'), { uid: 'bob', g: 'gw13', team: 'ARS', at: serverTimestamp() }));
  await assertFails(setDoc(doc(f, 'rounds/gw13'), { submitted: { alice: true } }, { merge: true }));
  await assertFails(setDoc(doc(f, 'picks/gw13_bob'), { uid: 'bob', g: 'gw13', team: 'XYZ', at: serverTimestamp() }));
  // The stored deadline must match the real one, so nobody can make their pick visible early or late.
  await assertFails(setDoc(doc(f, 'picks/gw13_bob'), { uid: 'bob', g: 'gw13', team: 'ARS', at: serverTimestamp(), dl: past() }));
});

test('players who are out, or never joined, cannot pick', async () => {
  await setupGame(); await join('alice', 'Alice'); await join('bob', 'Bob');
  await assertFails(pick('stranger', 'gw13', 'ARS'));
  await assertSucceeds(updateDoc(doc(db('org'), 'game/main'), { alive: ['alice'] }));
  await assertFails(pick('bob', 'gw13', 'ARS'));
});

test('only the organiser can change fixtures and results', async () => {
  await setupGame(); await join('alice', 'Alice');
  await assertFails(updateDoc(doc(db('alice'), 'fixtures/gw13'), { matches: [{ hs: 1 }] }));
  await assertSucceeds(updateDoc(doc(db('org'), 'fixtures/gw13'), { matches: [{ hs: 1 }] }));
});
