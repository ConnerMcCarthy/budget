import { DatabaseSync } from 'node:sqlite';
import { ratioFor, split } from '../public/money.js';

export class BadInput extends Error {}
const need = (ok, msg) => { if (!ok) throw new BadInput(msg); };

const text = (v, name, max = 60, min = 1) => {
  need(typeof v === 'string', `${name} is missing.`);
  const s = v.trim();
  need(s.length >= min, `${name} is missing.`);
  need(s.length <= max, `${name} is too long.`);
  return s;
};
const num = (v, name, min, max) => {
  need(typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max, `${name} must be a number from ${min} to ${max}.`);
  return v;
};
const cents = (v, name, min = 0) => {
  need(Number.isSafeInteger(v) && v >= min && v <= 1e9, `${name} must be ${min ? 'more than $0' : '$0 or more'}.`);
  return v;
};
const oneOf = (v, name, list) => { need(list.includes(v), `${name} isn't valid.`); return v; };
const day = (v) => {
  need(typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v), 'Pick a date.');
  const d = new Date(`${v}T00:00:00Z`);
  need(!Number.isNaN(+d) && d.toISOString().slice(0, 10) === v, 'Pick a real date.');
  return v;
};

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, rate_cents INTEGER NOT NULL, hours REAL NOT NULL, tax_pct REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, cents INTEGER NOT NULL, times REAL NOT NULL, per TEXT NOT NULL,
      split TEXT NOT NULL, essential INTEGER NOT NULL, estimate INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY, day TEXT NOT NULL, category_id INTEGER REFERENCES categories(id),
      cents INTEGER NOT NULL, a_cents INTEGER NOT NULL, paid_by TEXT NOT NULL, note TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS goals (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, target_cents INTEGER NOT NULL, months REAL NOT NULL,
      saved_cents INTEGER NOT NULL, monthly_cents INTEGER NOT NULL);
  `);

  // Personal costs belong only to whoever paid. A shared entry with no category is one person paying the other back.
  if (!db.prepare('PRAGMA table_info(entries)').all().some((c) => c.name === 'personal')) {
    db.exec('ALTER TABLE entries ADD COLUMN personal INTEGER NOT NULL DEFAULT 0');
  }

  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const hit = (r, what) => need(r.changes > 0, `That ${what} no longer exists. Reload the page.`);
  const people = () => db.prepare('SELECT * FROM people ORDER BY id').all();

  const addCategory = (c) => run(
    'INSERT INTO categories (name, cents, times, per, split, essential, estimate) VALUES (?,?,?,?,?,?,?)', ...category(c));
  const addGoal = (g) => run(
    'INSERT INTO goals (name, target_cents, months, saved_cents, monthly_cents) VALUES (?,?,?,?,?)', ...goal(g));

  const category = (c) => [
    text(c.name, 'Name'), cents(c.cents, 'Amount'), num(c.times, 'Times', 0.01, 100),
    oneOf(c.per, 'Period', ['week', 'month', 'year']), oneOf(c.split, 'Split', ['income', 'half', 'a', 'b']),
    c.essential ? 1 : 0, c.estimate ? 1 : 0];
  const goal = (g) => {
    const months = num(g.months, 'Months of essentials', 0, 60);
    return [text(g.name, 'Name'), cents(g.target_cents, 'Target', months ? 0 : 1), months,
      cents(g.saved_cents, 'Saved so far'), cents(g.monthly_cents, 'Monthly amount')];
  };

  if (!people().length) {
    tx(() => {
      run("INSERT INTO people VALUES ('a', 'Person 1', 2000, 40, 15), ('b', 'Person 2', 2000, 40, 15)");
      const line = { times: 1, per: 'month', split: 'income', essential: true, estimate: true };
      addCategory({ ...line, name: 'Rent', cents: 100000, estimate: false });
      addCategory({ ...line, name: 'Utilities', cents: 20000 });
      addCategory({ ...line, name: 'Food', cents: 50000 });
      addCategory({ ...line, name: 'Going out', cents: 5000, times: 2, per: 'week', essential: false });
      addGoal({ name: 'Emergency fund', target_cents: 0, months: 3, saved_cents: 0, monthly_cents: 60000 });
      addGoal({ name: 'Trip or big purchase', target_cents: 150000, months: 0, saved_cents: 0, monthly_cents: 20000 });
    });
  }

  const entry = (e, old) => {
    const amount = cents(e.cents, 'Amount', 1);
    const personal = e.personal === true;
    const cat = e.category_id == null ? null : db.prepare('SELECT * FROM categories WHERE id = ?').get(num(e.category_id, 'Category', 1, 1e9));
    need(cat ? !cat.archived || old?.category_id === cat.id : personal && e.category_id == null, 'Pick a category.');
    const rest = [oneOf(e.paid_by, 'Paid by', ['a', 'b', 'joint']), text(e.note ?? '', 'Note', 120, 0)];
    if (personal) {
      need(e.paid_by !== 'joint', 'A personal cost belongs to one of you. Pick who paid.');
      return [day(e.day), cat?.id ?? null, amount, e.paid_by === 'a' ? amount : 0, ...rest, 1];
    }
    const keep = old && !old.personal && old.category_id === cat.id;
    // The split is fixed when a cost is entered, so a later pay change doesn't rewrite the past.
    const ratio = keep ? old.a_cents / old.cents : ratioFor(cat.split, ...people());
    const aCents = keep && old.cents === amount ? old.a_cents : split(amount, ratio)[0];
    return [day(e.day), cat.id, amount, aCents, ...rest, 0];
  };

  return {
    close: () => db.close(),
    state: () => ({
      people: people(),
      categories: db.prepare('SELECT * FROM categories ORDER BY id').all(),
      entries: db.prepare('SELECT * FROM entries ORDER BY day DESC, id DESC').all(),
      goals: db.prepare('SELECT * FROM goals ORDER BY id').all(),
    }),
    savePeople: (list) => {
      need(Array.isArray(list) && list.length === 2, 'Both incomes are needed.');
      tx(() => list.forEach((p, i) => run('UPDATE people SET name=?, rate_cents=?, hours=?, tax_pct=? WHERE id=?',
        text(p.name, 'Name', 30), cents(p.rate_cents, 'Hourly pay'), num(p.hours, 'Hours', 0, 168),
        num(p.tax_pct, 'Tax', 0, 90), 'ab'[i])));
    },
    addCategory,
    editCategory: (id, c) => hit(run(
      'UPDATE categories SET name=?, cents=?, times=?, per=?, split=?, essential=?, estimate=? WHERE id=? AND archived=0', ...category(c), id), 'budget line'),
    // Kept as archived so costs already entered against it still make sense.
    removeCategory: (id) => hit(run('UPDATE categories SET archived=1 WHERE id=? AND archived=0', id), 'budget line'),
    addEntry: (e) => run('INSERT INTO entries (day, category_id, cents, a_cents, paid_by, note, personal) VALUES (?,?,?,?,?,?,?)', ...entry(e)),
    editEntry: (id, e) => {
      const old = db.prepare('SELECT * FROM entries WHERE id=? AND (category_id IS NOT NULL OR personal=1)').get(id);
      need(old, 'That cost no longer exists. Reload the page.');
      run('UPDATE entries SET day=?, category_id=?, cents=?, a_cents=?, paid_by=?, note=?, personal=? WHERE id=?', ...entry(e, old), id);
    },
    removeEntry: (id) => hit(run('DELETE FROM entries WHERE id=?', id), 'cost'),
    // One person paying the other back: no category, and all of it is for the other person.
    settle: (s) => {
      const from = oneOf(s.from, 'Payer', ['a', 'b']);
      const amount = cents(s.cents, 'Amount', 1);
      run('INSERT INTO entries (day, category_id, cents, a_cents, paid_by, note) VALUES (?,NULL,?,?,?,?)',
        day(s.day), amount, from === 'b' ? amount : 0, from, 'Settled up');
    },
    addGoal,
    editGoal: (id, g) => hit(run('UPDATE goals SET name=?, target_cents=?, months=?, saved_cents=?, monthly_cents=? WHERE id=?', ...goal(g), id), 'goal'),
    removeGoal: (id) => hit(run('DELETE FROM goals WHERE id=?', id), 'goal'),
    deposit: (id, b) => hit(run('UPDATE goals SET saved_cents = saved_cents + ? WHERE id=?', cents(b.cents, 'Amount', 1), id), 'goal'),
    planSaving: (list) => {
      need(Array.isArray(list) && list.length <= 200, 'Plan is not valid.');
      tx(() => list.forEach((g) => hit(run('UPDATE goals SET monthly_cents=? WHERE id=?',
        cents(g.monthly_cents, 'Monthly amount'), num(g.id, 'Goal', 1, 1e9)), 'goal')));
    },
  };
}
