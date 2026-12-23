import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as M from '../public/money.js';
import { openStore } from '../src/db.js';
import { openAuth, writePassword } from '../src/auth.js';
import { createApp } from '../src/server.js';

// $30/hr against $20/hr, so a 60 / 40 split.
const earn = (s) => s.savePeople([3000, 2000].map((rate_cents, i) => ({ name: `P${i}`, rate_cents, hours: 20, tax_pct: 15 })));

test('costs split by income', () => {
  const store = openStore(':memory:');
  earn(store);
  const s = store.state();
  assert.deepEqual(M.split(100000, M.incomeRatio(...s.people)), [60000, 40000]);
  const sum = M.summary(s);
  assert.equal(M.grossMonthly(s.people[0]), 260000);
  assert.equal(sum.totalCosts, 100000 + 20000 + 50000 + 43333);
  assert.equal(sum.essentials, 170000);
});

test('hours worked do not change the split', () => {
  assert.equal(M.incomeRatio({ rate_cents: 3000, hours: 5 }, { rate_cents: 2000, hours: 40 }), 0.6);
});

test('splits always add up, and nobody earning means an even split', () => {
  for (let c = 0; c < 500; c++) { const [a, b] = M.split(c, 0.6); assert.equal(a + b, c); }
  assert.equal(M.incomeRatio({ rate_cents: 0, hours: 0 }, { rate_cents: 0, hours: 0 }), 0.5);
});

test('balance, settling up, and old costs keeping their split', () => {
  const s = openStore(':memory:');
  earn(s);
  const rent = { category_id: 1, cents: 100000, day: '2026-12-01', paid_by: 'a', note: '' };
  s.addEntry(rent);
  assert.equal(M.balance(s.state().entries), 40000);
  s.addEntry({ ...rent, cents: 5000, category_id: 3, paid_by: 'b' });
  assert.equal(M.balance(s.state().entries), 37000);
  s.addEntry({ ...rent, paid_by: 'joint' });
  assert.equal(M.balance(s.state().entries), 37000);
  s.savePeople(s.state().people.map((p) => ({ ...p, rate_cents: p.id === 'a' ? 6000 : 2000 })));
  s.editEntry(1, { ...rent, note: 'December' });
  assert.equal(M.balance(s.state().entries), 37000);
  s.settle({ from: 'b', cents: 37000, day: '2026-12-02' });
  assert.equal(M.balance(s.state().entries), 0);
  s.addEntry({ ...rent, paid_by: 'b' });
  s.settle({ from: 'a', cents: 75000, day: '2026-12-02' });
  assert.equal(M.balance(s.state().entries), 0);
});

test('personal costs stay out of the balance and can change type', () => {
  const s = openStore(':memory:');
  earn(s);
  const e = { category_id: null, cents: 5000, day: '2026-12-01', paid_by: 'a', note: 'shoes', personal: true };
  s.addEntry(e);
  s.addEntry({ ...e, paid_by: 'b', category_id: 3 });
  assert.equal(M.balance(s.state().entries), 0);
  assert.throws(() => s.addEntry({ ...e, paid_by: 'joint' }));
  assert.throws(() => s.addEntry({ ...e, personal: false }));
  s.editEntry(1, { ...e, category_id: 3, personal: false });
  assert.equal(M.balance(s.state().entries), 2000);
  s.editEntry(1, e);
  assert.equal(M.balance(s.state().entries), 0);
});

test('saving plans add up and finish dates round up', () => {
  const { goals } = openStore(':memory:').state();
  const spread = M.spreadSaving(goals, 235000, 40501);
  assert.equal(spread.reduce((t, g) => t + g.monthly_cents, 0), 40501);
  assert.equal(M.goalMonths(goals[0], 235000), 12);
  assert.equal(M.goalMonths(goals[0], 235000, 0), null);
});

test('bad input is refused', () => {
  const s = openStore(':memory:');
  const ok = { category_id: 1, cents: 100, day: '2026-12-01', paid_by: 'a', note: '' };
  for (const bad of [{ cents: 0 }, { cents: 1.5 }, { day: '2026-02-30' }, { paid_by: 'x' }, { category_id: 99 }]) {
    assert.throws(() => s.addEntry({ ...ok, ...bad }));
  }
  s.removeCategory(1);
  assert.throws(() => s.addEntry(ok));
});

test('the API needs the password, and locks after five wrong tries', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'budget-'));
  writePassword(join(dir, 'p.json'), 'correct horse');
  const app = createApp({ store: openStore(':memory:'), auth: openAuth(join(dir, 'p.json')), secure: true });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => { app.close(); app.closeAllConnections(); rmSync(dir, { recursive: true }); });
  const url = `http://127.0.0.1:${app.address().port}`;
  const post = (path, body, headers = {}, method = 'POST') => fetch(url + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await fetch(`${url}/api/state`)).status, 401);
  assert.equal((await fetch(`${url}/api/state`, { headers: { cookie: '__Host-budget=9999999999999.abc' } })).status, 401);
  assert.equal((await fetch(`${url}/data/password.json`)).status, 404);
  const res = await post('/api/login', { password: 'correct horse' });
  assert.match(res.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; .*Secure/);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/api/goals/1/deposit', { cents: 500 }, { cookie })).status, 200);
  assert.equal((await post('/api/goals/1/deposit', { cents: 500 }, { cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/goals/77/deposit', { cents: 500 }, { cookie })).status, 400);
  assert.equal((await (await fetch(`${url}/api/state`, { headers: { cookie } })).json()).goals[0].saved_cents, 500);
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/login', { password: 'no' })).status, 401);
  assert.equal((await post('/api/login', { password: 'correct horse' })).status, 429);
});
