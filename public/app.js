import * as M from './money.js';
import { parseCost, guessCategory } from './quick.js';

let S = null; // everything the server knows
let month = null; // month shown on the Costs page, YYYY-MM
let editing = null; // id of the cost being edited
let calc = null; // what-if numbers in the calculator; null means "use our real incomes"
const app = document.getElementById('app');

// ---------- helpers ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'width') el.style.width = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return el;
}
const fmt = (c, digits) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
const usd = (c) => fmt(c, c % 100 ? 2 : 0);
const round = (c) => fmt(Math.round(c / 100) * 100, 0);
const toCents = (v) => Math.round(Number(v) * 100);
const pct = (r) => `${Math.round(r * 1000) / 10}%`;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => iso(new Date());
const showDay = (s, opts = { month: 'short', day: 'numeric' }) => new Date(`${s}T12:00`).toLocaleDateString('en-US', opts);
const showMonth = (m) => showDay(`${m}-01`, { month: 'long', year: 'numeric' });
const live = () => S.categories.filter((c) => !c.archived);
const names = () => S.people.map((p) => p.name);
const isSpend = (e) => e.personal || e.category_id; // anything but paying each other back
/** Shared spending only: personal costs don't use up the shared budget. */
const spentIn = (m, id) => S.entries.reduce((t, e) => t + (e.category_id && !e.personal && e.day.startsWith(m) && (id == null || e.category_id === id) ? e.cents : 0), 0);

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'show';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, 4500);
}

async function api(method, path, body) {
  let res, data;
  try {
    res = await fetch(`/api/${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    data = await res.json();
  } catch { throw new Error("Couldn't reach the budget. Check your connection and try again."); }
  if (res.status === 401 && path !== 'login') { S = null; render(); }
  if (!res.ok) throw new Error(data.error);
  return data;
}
/** Saves a change, then redraws from what the server now has. */
async function save(method, path, body, done) {
  try { S = await api(method, path, body); } catch (e) { toast(e.message); return false; }
  if (done) toast(done);
  render();
  return true;
}
const form = (props, onsubmit, ...kids) => h('form', { ...props, oninput: (e) => { e.currentTarget.dirty = true; }, onsubmit: async (e) => {
  e.preventDefault();
  const el = e.currentTarget, btn = e.submitter;
  if (btn) btn.disabled = true;
  if (await saveOthers(el)) await onsubmit(new FormData(el));
  if (btn) btn.disabled = false;
} }, kids);
/** A form for something that already exists. `request` turns its fields into [method, path, body]. */
function editForm(props, request, done, ...kids) {
  const el = form(props, async (d) => { if (await save(...request(d), done)) calc = null; }, ...kids);
  el.request = () => request(new FormData(el));
  return el;
}
/** Saving redraws the page, so first save any other edits on it rather than lose them. */
async function saveOthers(current) {
  for (const el of document.forms) {
    if (el === current || !el.dirty || !el.request) continue;
    const box = el.closest('details'); if (box) box.open = true;
    if (!el.reportValidity()) return false;
    try { S = await api(...el.request()); el.dirty = false; } catch (e) { toast(e.message); return false; }
  }
  return true;
}
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
const money = (name, cents, props = {}) => h('span', { class: 'money' }, '$', h('input', { type: 'number', name, inputmode: 'decimal', min: 0, step: '0.01', required: true, value: cents == null ? '' : cents / 100, ...props }));
const select = (name, options, value, props = {}) => {
  const el = h('select', { name, ...props }, options.map(([v, t]) => h('option', { value: v }, t)));
  if (value != null) el.value = value;
  return el;
};
const removeBtn = (what, path, question) => h('button', { type: 'button', class: 'quiet', 'aria-label': `Remove ${what}`,
  onclick: async (e) => { if (confirm(question) && await saveOthers(e.target.form)) save('DELETE', path, undefined, 'Removed.'); } }, 'Remove');

const meter = (value, max, label) => h('div', { class: `meter${value > max ? ' over' : ''}`, role: 'img', 'aria-label': label },
  h('i', { width: `${max > 0 ? Math.min(100, (value / max) * 100) : value > 0 ? 100 : 0}%` }));
const splitBar = (ratio) => h('div', { class: 'splitbar', 'aria-hidden': 'true' },
  ratio > 0 && h('i', { class: 'a', width: pct(ratio) }), ratio < 1 && h('i', { class: 'b', width: pct(1 - ratio) }));
const who = (i, name = names()[i]) => h('span', { class: `who ${'ab'[i]}` }, name);

// ---------- calculator tile ----------
function calculator() {
  const fresh = () => ({ people: S.people.map((p) => ({ ...p })), cents: live().find((c) => c.name === 'Rent')?.cents ?? 100000 });
  calc ??= fresh();
  const out = h('div', { class: 'calc-out', 'aria-live': 'polite' });
  const keep = h('button', { type: 'button', onclick: async () => {
    if (await save('PUT', 'people', calc.people, 'Saved as your pay.')) { calc = null; render(); }
  } }, 'Use as our real pay');
  const reset = h('button', { type: 'button', class: 'quiet', onclick: () => { calc = null; render(); } }, 'Reset');
  const actions = h('div', { class: 'row' }, keep, reset);
  const cost = money('cost', calc.cents, { id: 'calc-cost', oninput: (e) => { calc.cents = toCents(e.target.value); draw(); } });

  function draw() {
    const [a, b] = calc.people;
    const ratio = M.incomeRatio(a, b);
    const parts = M.split(calc.cents, ratio);
    const rates = a.rate_cents + b.rate_cents;
    out.replaceChildren(
      splitBar(ratio),
      h('div', { class: 'pair' }, [0, 1].map((i) => h('div', {},
        who(i, calc.people[i].name),
        h('strong', { class: 'big' }, usd(parts[i])),
        h('small', {}, `${pct(i ? 1 - ratio : ratio)} of the cost`,
          calc.people[i].rate_cents > 0 && [h('br'), `${Math.round((parts[i] / calc.people[i].rate_cents) * 10) / 10} hours of work`])))),
      h('p', { class: 'note' }, rates > 0
        ? `Split by hourly pay, so it takes each of you the same hours of work. An even split would be ${usd(Math.round(calc.cents / 2))} each.`
        : 'Enter hourly pay for at least one of you.'));
    actions.hidden = calc.people.every((p, i) => p.rate_cents === S.people[i].rate_cents);
  }
  const presets = [...live().map((c) => [c.name, M.monthly(c)]), ['Everything', live().reduce((t, c) => t + M.monthly(c), 0)]];
  const tile = h('section', { class: 'tile calc' },
    h('h2', {}, 'Split a cost by hourly pay'),
    h('div', { class: 'calc-in' }, calc.people.map((p, i) => h('fieldset', {},
      h('legend', {}, who(i, p.name)),
      field('Pay per hour', money('rate', p.rate_cents, { oninput: (e) => { p.rate_cents = toCents(e.target.value); draw(); } })))),
      h('fieldset', {}, h('legend', {}, 'The cost'), field('Amount', cost),
        h('div', { class: 'chips' }, presets.map(([n, c]) => h('button', { type: 'button', class: 'chip', onclick: () => {
          calc.cents = c; cost.querySelector('input').value = c / 100; draw();
        } }, n))))),
    out, actions);
  draw();
  return tile;
}

// ---------- quick add (the home page) ----------
function quickAdd() {
  if (!live().length) return h('section', { class: 'tile quick' }, h('p', {}, 'Add a budget line first, then enter costs here.'), h('a', { class: 'more', href: '#budget' }, 'Go to Budget'));
  const [a, b] = names();
  let picked = false; // a category chosen by hand beats the guess
  const box = h('input', { type: 'text', class: 'quickbox', maxlength: 130, autocomplete: 'off', enterkeyhint: 'done', placeholder: '24.50 ramen', 'aria-label': 'Cost and what it was for', oninput: update });
  const cat = select('category', [['', 'Pick a category'], ...live().map((c) => [c.id, c.name])], '', { 'aria-label': 'Category', onchange: () => { picked = cat.value !== ''; } });
  const amount = h('strong', { class: 'num' });
  let personal = false;
  const types = [[false, 'Shared'], [true, 'Personal']].map(([v, t]) => h('button', { type: 'button', 'aria-pressed': String(v === personal), onclick: () => {
    personal = v;
    types.forEach((x) => x.setAttribute('aria-pressed', String(x.textContent === t)));
    hint.textContent = v ? 'Tap whose cost it is to add it' : 'Tap who paid to add it';
    buttons[2].hidden = v; // a personal cost can't be split
    cat.options[0].text = v ? 'No category' : 'Pick a category';
  } }, t));
  const hint = h('span', { class: 'note' }, 'Tap who paid to add it');
  const preview = h('div', { class: 'quickpreview', 'aria-live': 'polite', hidden: true }, amount, cat);
  function update() {
    const { cents, note } = parseCost(box.value);
    preview.hidden = !box.value.trim();
    amount.textContent = cents ? usd(cents) : 'Add a price';
    if (!picked) cat.value = guessCategory(note, S.categories, S.entries) ?? '';
  }
  async function add(paid_by) {
    const { cents, note } = parseCost(box.value);
    if (!cents) { toast('Type a price and what it was for, like 24.50 ramen.'); return box.focus(); }
    if (!cat.value && !personal) { toast('Pick a category. It will be remembered next time.'); return cat.focus(); }
    buttons.forEach((x) => { x.disabled = true; });
    const ok = await save('POST', 'entries', { cents, note, category_id: Number(cat.value) || null, day: today(), paid_by, personal },
      personal ? `Added ${usd(cents)} as ${names()[paid_by === 'a' ? 0 : 1]}'s personal cost.` : `Added ${usd(cents)} to ${cat.selectedOptions[0].text}.`);
    if (!ok) buttons.forEach((x) => { x.disabled = false; });
  }
  const buttons = [['b', b], ['a', a], ['joint', 'Split']].map(([id, t]) => h('button', { type: 'button', onclick: () => add(id) }, t));
  return h('form', { class: 'tile quick', onsubmit: (e) => { e.preventDefault(); box.blur(); if (box.value.trim()) toast(personal ? 'Now tap whose cost it is.' : 'Now tap who paid.'); } },
    h('h2', {}, 'What did you spend?'), box,
    h('div', { class: 'toggle', role: 'group', 'aria-label': 'Shared or personal' }, types), preview,
    hint, h('div', { class: 'quickwho', role: 'group', 'aria-label': 'Who' }, buttons));
}

// ---------- shared pieces ----------
function costForm(entry) {
  const cats = S.categories.filter((c) => !c.archived || c.id === entry?.category_id);
  if (!cats.length) return h('p', { class: 'note' }, 'Add a budget line on the Budget page first.');
  const [a, b] = names();
  return form({ class: 'stack' }, async (d) => {
    const body = { cents: toCents(d.get('amount')), category_id: Number(d.get('category')) || null, personal: d.get('type') === 'personal', day: d.get('day'), paid_by: d.get('paid_by'), note: d.get('note') };
    localStorage.setItem('paidBy', body.paid_by);
    const wasEditing = editing; editing = null;
    const ok = await save(entry ? 'PUT' : 'POST', entry ? `entries/${entry.id}` : 'entries', body, entry ? 'Cost updated.' : `Added ${usd(body.cents)}.`);
    if (!ok) editing = wasEditing;
  },
  h('div', { class: 'grid2' },
    field('Amount', money('amount', entry?.cents, { min: '0.01' })),
    field('Category', select('category', [...cats.map((c) => [c.id, c.name]), ['', 'None (personal only)']], entry ? entry.category_id ?? '' : null)),
    field('Paid by', select('paid_by', [['a', a], ['b', b], ['joint', 'Both (split)']], entry?.paid_by ?? localStorage.getItem('paidBy') ?? 'a')),
    field('Type', select('type', [['shared', 'Shared'], ['personal', 'Personal']], entry?.personal ? 'personal' : 'shared')),
    field('Date', h('input', { type: 'date', name: 'day', required: true, value: entry?.day ?? today() })),
    field('Note (optional)', h('input', { name: 'note', maxlength: 120, value: entry?.note ?? '' }))),
  h('div', { class: 'row' }, h('button', {}, entry ? 'Save changes' : 'Add cost'),
    entry && h('button', { type: 'button', class: 'quiet', onclick: () => { editing = null; render(); } }, 'Cancel')));
}

function settleTile(size = '') {
  const n = M.balance(S.entries);
  const [a, b] = names();
  const from = n > 0 ? 'b' : 'a';
  return h('section', { class: `tile ${size}` }, h('h2', {}, 'Who owes who'),
    n === 0 ? [h('strong', { class: 'big' }, 'All square'), h('p', { class: 'note' }, 'When one of you pays for something shared, the difference shows up here.')]
      : [h('strong', { class: 'big' }, usd(Math.abs(n))),
        h('p', {}, n > 0 ? `${b} owes ${a}` : `${a} owes ${b}`),
        h('button', { type: 'button', class: 'second', onclick: () => confirm(`Record that ${from === 'a' ? a : b} paid back ${usd(Math.abs(n))}?`)
          && save('POST', 'settle', { from, cents: Math.abs(n), day: today() }, 'Settled up.') }, 'Mark as paid back')]);
}

// ---------- pages ----------
function recentSpends() {
  const list = S.entries.filter(isSpend).slice(0, 10);
  const [a, b] = names();
  const payer = { a: `${a} paid`, b: `${b} paid`, joint: 'Split' };
  const cat = Object.fromEntries(S.categories.map((c) => [c.id, c.name]));
  return h('section', { class: 'tile quick' }, h('h2', {}, 'Recent spends'),
    list.length ? [h('ul', { class: 'list recent' }, list.map((e) => h('li', {},
      h('span', { class: 'what' }, h('b', {}, e.note || cat[e.category_id] || 'Personal cost'),
        h('small', {}, [showDay(e.day), e.note && cat[e.category_id], e.personal ? `${e.paid_by === 'a' ? a : b}, personal` : payer[e.paid_by]].filter(Boolean).join(' · '))),
      h('span', { class: 'num' }, usd(e.cents))))),
    h('a', { class: 'more', href: '#costs' }, 'See or edit all costs')]
      : h('p', { class: 'note' }, 'Costs you add will show up here.'));
}
const home = () => [quickAdd(), recentSpends()];

function overview() {
  const m = today().slice(0, 7);
  const sum = M.summary(S);
  const spent = spentIn(m);
  const link = (href, text) => h('a', { class: 'more', href }, text);

  const out = live().find((c) => c.per === 'week' && c.times > 1);
  let outings = null;
  if (out) {
    const start = new Date(); start.setHours(12); start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    const end = new Date(start); end.setDate(end.getDate() + 6);
    const week = S.entries.filter((e) => e.category_id === out.id && !e.personal && e.day >= iso(start) && e.day <= iso(end));
    const used = week.reduce((t, e) => t + e.cents, 0), budget = Math.round(out.cents * out.times);
    outings = h('section', { class: 'tile' }, h('h2', {}, `${out.name} this week`),
      h('strong', { class: 'big' }, `${week.length} of ${out.times}`),
      meter(used, budget, `${usd(used)} of ${usd(budget)}`),
      h('p', {}, used > budget ? `${usd(used - budget)} over this week's ${usd(budget)}` : `${usd(budget - used)} left of ${usd(budget)}`));
  }

  const goal = S.goals.find((g) => M.goalLeft(g, sum.essentials) > 0);
  const saved = S.goals.reduce((t, g) => t + g.saved_cents, 0);
  return [
    calculator(),
    h('section', { class: 'tile add' }, h('h2', {}, 'Add a cost'), costForm()),
    h('section', { class: 'tile' }, h('h2', {}, `Spent in ${showDay(today(), { month: 'long' })}`),
      h('strong', { class: 'big' }, usd(spent)), meter(spent, sum.totalCosts, `${usd(spent)} of ${usd(sum.totalCosts)}`),
      h('p', {}, spent > sum.totalCosts ? `${round(spent - sum.totalCosts)} over the ${round(sum.totalCosts)} budget` : `${round(sum.totalCosts - spent)} left of ${round(sum.totalCosts)}`),
      link('#costs', 'See all costs')),
    outings,
    settleTile(),
    h('section', { class: outings ? 'tile half' : 'tile' }, h('h2', {}, 'Savings'),
      h('strong', { class: 'big' }, usd(saved)),
      goal ? [meter(goal.saved_cents, M.goalTarget(goal, sum.essentials), `${goal.name} progress`),
        h('p', {}, `${goal.name}: ${round(goal.saved_cents)} of ${round(M.goalTarget(goal, sum.essentials))}`)]
        : h('p', {}, S.goals.length ? 'Every goal is reached.' : 'No goals yet.'),
      link('#savings', 'Savings plan')),
    h('section', { class: outings ? 'tile half' : 'tile full' }, h('h2', {}, 'Left over each month'),
      h('strong', { class: 'big' }, round(sum.free[0] + sum.free[1])),
      h('p', {}, `After ${round(sum.totalCosts)} of costs and ${round(sum.totalSaving)} of saving`),
      link('#budget', 'Adjust the budget')),
  ];
}

/** Personal costs in the month shown, against what the plan leaves each person. */
function personalTile() {
  const free = M.summary(S).free;
  return h('section', { class: 'tile half' }, h('h2', {}, 'Personal spending'), [0, 1].map((i) => {
    const s = S.entries.reduce((t, e) => t + (e.personal && e.paid_by === 'ab'[i] && e.day.startsWith(month) ? e.cents : 0), 0);
    const max = Math.max(0, free[i]);
    return h('div', { class: 'catrow' }, who(i), h('span', { class: 'num' }, `${usd(s)} of ${round(max)}`), meter(s, max, `${names()[i]}: ${usd(s)} of ${usd(max)}`));
  }), h('p', { class: 'note' }, 'Measured against what the budget leaves each of you. Not part of who owes who.'));
}

function costs() {
  month ??= today().slice(0, 7);
  const step = (n) => () => { const d = new Date(`${month}-15T12:00`); d.setMonth(d.getMonth() + n); month = iso(d).slice(0, 7); render(); };
  const list = S.entries.filter((e) => e.day.startsWith(month));
  const cat = Object.fromEntries(S.categories.map((c) => [c.id, c]));
  const entry = S.entries.find((e) => e.id === editing);
  const [a, b] = names();
  const payer = { a, b, joint: 'both' };
  const rows = S.categories.filter((c) => !c.archived || spentIn(month, c.id) > 0);
  return [
    h('section', { class: 'tile add', id: 'cost-form' }, h('h2', {}, entry ? 'Edit cost' : 'Add a cost'), costForm(entry)),
    h('section', { class: 'tile wide' },
      h('div', { class: 'head' }, h('h2', {}, showMonth(month)), h('div', { class: 'row' },
        h('button', { type: 'button', class: 'second', onclick: step(-1), 'aria-label': 'Previous month' }, '←'),
        h('button', { type: 'button', class: 'second', onclick: step(1), 'aria-label': 'Next month' }, '→'))),
      rows.map((c) => {
        const s = spentIn(month, c.id), max = c.archived ? 0 : M.monthly(c);
        return h('div', { class: 'catrow' }, h('span', {}, c.name), h('span', { class: 'num' }, `${usd(s)} of ${round(max)}`,
          s > max && h('b', { class: 'overtext' }, ` ${usd(s - max)} over`)), meter(s, max, `${c.name}: ${usd(s)} of ${usd(max)}`));
      })),
    settleTile('half'),
    personalTile(),
    h('section', { class: 'tile full' }, h('h2', {}, 'Costs entered'),
      list.length ? h('ul', { class: 'list' }, list.map((e) => h('li', {},
        h('span', { class: 'day' }, showDay(e.day)),
        h('span', { class: 'what' }, h('b', {}, e.category_id ? cat[e.category_id].name : e.personal ? 'Personal' : 'Settled up'), isSpend(e) && e.note && ` ${e.note}`,
          h('small', {}, e.personal ? `${payer[e.paid_by]}'s personal cost, not shared` : e.category_id ? `Paid by ${payer[e.paid_by]}. Shares: ${a} ${usd(e.a_cents)}, ${b} ${usd(e.cents - e.a_cents)}`
            : `${payer[e.paid_by]} paid ${e.paid_by === 'a' ? b : a} back`)),
        h('span', { class: 'num' }, usd(e.cents)),
        h('span', { class: 'row' },
          isSpend(e) && h('button', { type: 'button', class: 'quiet', onclick: () => { editing = e.id; render(); document.getElementById('cost-form').scrollIntoView({ block: 'center' }); } }, 'Edit'),
          removeBtn('this cost', `entries/${e.id}`, `Remove this ${usd(e.cents)} entry?`)))))
        : h('p', { class: 'note' }, `Nothing entered for ${showMonth(month)}.`)),
  ];
}

const SPLITS = () => [['income', 'By hourly pay'], ['half', '50 / 50'], ['a', `${names()[0]} pays`], ['b', `${names()[1]} pays`]];
// editForm takes the request itself; a new-item form saves it.
const submitArgs = (existing, request, added) => (existing ? [request, 'Saved.'] : [(d) => save(...request(d), added)]);
function lineForm(c) {
  return (c ? editForm : form)({ class: `line${c ? '' : ' new'}` }, ...submitArgs(c, (d) => [c ? 'PUT' : 'POST', c ? `categories/${c.id}` : 'categories', {
    name: d.get('name'), cents: toCents(d.get('amount')), times: Number(d.get('times')), per: d.get('per'),
    split: d.get('split'), essential: d.has('essential'), estimate: d.has('estimate'),
  }], 'Budget line added.'),
  field('Name', h('input', { name: 'name', required: true, maxlength: 60, value: c?.name ?? '', placeholder: c ? null : 'Phones, car, pets…' })),
  field('Amount', money('amount', c?.cents)),
  field('Times', h('input', { type: 'number', name: 'times', min: '0.01', max: 100, step: '0.01', required: true, value: c?.times ?? 1 })),
  field('Every', select('per', [['week', 'week'], ['month', 'month'], ['year', 'year']], c?.per ?? 'month')),
  field('Split', select('split', SPLITS(), c?.split ?? 'income')),
  h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'essential', checked: !!c?.essential }), 'Essential'),
  h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'estimate', checked: !!c?.estimate }), 'Just a guess'),
  h('div', { class: 'row' }, h('button', { class: c ? 'second' : null }, c ? 'Save' : 'Add line'),
    c && removeBtn(c.name, `categories/${c.id}`, `Remove ${c.name} from the budget? Costs already entered are kept.`)),
  c && h('p', { class: 'note permonth' }, `${usd(M.monthly(c))} a month`,
    (([x, y]) => `: ${names()[0]} ${usd(x)}, ${names()[1]} ${usd(y)}`)(M.split(M.monthly(c), M.ratioFor(c.split, ...S.people)))));
}

function budget() {
  const sum = M.summary(S);
  const line = (label, v, sign = '') => h('tr', {}, h('th', { scope: 'row' }, label), v.map((x) => h('td', {}, sign + round(x))), h('td', {}, sign + round(v[0] + v[1])));
  const guesses = live().filter((c) => c.estimate).map((c) => c.name);
  return [
    h('section', { class: 'tile wide' }, h('h2', {}, 'A typical month'),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}), [0, 1].map((i) => h('th', { scope: 'col' }, who(i))), h('th', { scope: 'col' }, 'Together'))),
        h('tbody', {}, line('Take-home pay', sum.income), line('Shared costs', sum.costs, '−'), line('Saving', sum.saving, '−')),
        h('tfoot', {}, line('Left for yourselves', sum.free))),
      sum.free.some((x) => x < 0) && h('p', { class: 'overtext' }, 'This plan costs more than one of you brings home. Lower a cost or the monthly saving.'),
      guesses.length > 0 && h('p', { class: 'note' }, `Still guesses: ${guesses.join(', ')}. Update them below when you know the real numbers.`)),
    h('section', { class: 'tile' }, h('h2', {}, 'Your incomes'),
      editForm({ class: 'stack' }, (d) => {
        const people = [0, 1].map((i) => ({ name: d.get(`name${i}`), rate_cents: toCents(d.get(`rate${i}`)), hours: Number(d.get(`hours${i}`)), tax_pct: Number(d.get(`tax${i}`)) }));
        return ['PUT', 'people', people];
      }, 'Saved.', S.people.map((p, i) => h('fieldset', { class: 'grid2' }, h('legend', {}, who(i)),
        field('Name', h('input', { name: `name${i}`, required: true, maxlength: 30, value: p.name })),
        field('Pay per hour', money(`rate${i}`, p.rate_cents)),
        field('Hours a week', h('input', { type: 'number', name: `hours${i}`, min: 0, max: 168, step: '0.5', required: true, value: p.hours })),
        field('Tax taken out %', h('input', { type: 'number', name: `tax${i}`, min: 0, max: 90, step: '0.1', required: true, value: p.tax_pct })))),
      h('p', { class: 'note' }, 'Costs are split by hourly pay. Hours and tax only change your take-home pay. Check a pay stub for the real tax percentage.'),
      h('div', {}, h('button', {}, 'Save incomes')))),
    h('section', { class: 'tile full' }, h('h2', {}, 'Budget lines'), live().map(lineForm), h('h3', {}, 'Add a line'), lineForm()),
  ];
}

function savings() {
  const sum = M.summary(S);
  const ess = sum.essentials;
  const open = S.goals.filter((g) => M.goalLeft(g, ess) > 0);
  const when = (n) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + n); return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); };
  const plans = [['Gentle', 0.1], ['Steady', 0.2], ['Fast', 0.3]].map(([name, r]) => {
    const total = Math.round((sum.totalIncome * r) / 100) * 100;
    const parts = M.split(total, M.incomeRatio(...S.people));
    const spread = M.spreadSaving(S.goals, ess, total);
    const first = open[0] && M.goalMonths(open[0], ess, spread[0].monthly_cents);
    const fits = [0, 1].every((i) => sum.income[i] - sum.costs[i] - parts[i] >= 0);
    const current = open.length > 0 && total === sum.totalSaving;
    return h('div', { class: `plan${current ? ' current' : ''}` }, h('h3', {}, name),
      h('strong', { class: 'big' }, round(total)), h('small', {}, `a month, ${r * 100}% of take-home`),
      h('p', {}, `${names()[0]} ${usd(parts[0])}, ${names()[1]} ${usd(parts[1])}`),
      first != null && h('p', { class: 'note' }, `${open[0].name} done by ${when(first)}`),
      !fits && h('p', { class: 'overtext' }, "Doesn't fit the current budget"),
      h('button', { type: 'button', class: 'second', disabled: !open.length || current || !fits, onclick: () => save('PUT', 'goals', spread, `${name} plan set.`) }, current ? 'Current plan' : 'Use this plan'));
  });
  const goalForm = (g) => (g ? editForm : form)({ class: 'stack' }, ...submitArgs(g, (d) => {
    const months = Number(d.get('months') || 0);
    return [g ? 'PUT' : 'POST', g ? `goals/${g.id}` : 'goals', { name: d.get('name'), months, target_cents: toCents(d.get('target') || 0),
      saved_cents: toCents(d.get('saved')), monthly_cents: toCents(d.get('monthly')) }];
  }, 'Goal added.'), h('div', { class: 'grid2' },
    field('Goal', h('input', { name: 'name', required: true, maxlength: 60, value: g?.name ?? '' })),
    g?.months ? field('Months of essentials', h('input', { type: 'number', name: 'months', min: '0.5', max: 60, step: '0.5', required: true, value: g.months }))
      : field('Target', money('target', g?.target_cents, { min: '0.01' })),
    field('Saved so far', money('saved', g?.saved_cents ?? 0)),
    field('Each month', money('monthly', g?.monthly_cents ?? 0))),
  h('div', { class: 'row' }, h('button', { class: g ? 'second' : null }, g ? 'Save' : 'Add goal'), g && removeBtn(g.name, `goals/${g.id}`, `Remove the goal ${g.name}?`)));

  const spare = sum.beforeSaving - sum.totalSaving;
  return [
    h('section', { class: 'tile full' }, h('h2', {}, 'Pick a pace'),
      h('p', {}, `After shared costs you have ${round(sum.beforeSaving)} a month together. You plan to save ${round(sum.totalSaving)}, which ${spare < 0 ? `is ${round(-spare)} more than you have` : `leaves ${round(spare)} to spend freely`}.`),
      h('div', { class: 'plans' }, plans),
      h('p', { class: 'note' }, 'A plan divides the monthly amount between your unfinished goals in their current proportions.')),
    S.goals.map((g) => {
      const target = M.goalTarget(g, ess), n = M.goalMonths(g, ess);
      return h('section', { class: 'tile half' }, h('h2', {}, g.name),
        h('strong', { class: 'big' }, usd(g.saved_cents)), meter(g.saved_cents, Math.max(target, g.saved_cents), `${usd(g.saved_cents)} of ${usd(target)}`),
        h('p', {}, `of ${usd(target)}${g.months ? `, ${g.months} months of essentials` : ''}`),
        h('p', { class: 'note' }, n === 0 ? 'Reached.' : n === null ? 'Set a monthly amount to see a finish date.' : `At ${usd(g.monthly_cents)} a month, done by ${when(n)}.`),
        form({ class: 'row deposit' }, (d) => save('POST', `goals/${g.id}/deposit`, { cents: toCents(d.get('amount')) }, `Added to ${g.name}.`),
          money('amount', null, { min: '0.01', 'aria-label': `Amount to add to ${g.name}` }), h('button', {}, 'Add money')),
        h('details', {}, h('summary', {}, 'Edit goal'), goalForm(g)));
    }),
    h('section', { class: `tile ${S.goals.length % 2 ? 'half' : 'full'}` }, h('h2', {}, 'New goal'), goalForm()),
  ];
}

function login() {
  const err = h('p', { class: 'overtext', role: 'alert' });
  return h('main', { class: 'login' }, form({ class: 'tile stack' }, async (d) => {
    try { S = await api('POST', 'login', { password: d.get('password') }); render(); } catch (e) { err.textContent = e.message; }
  }, h('h1', {}, 'Budget'), h('input', { type: 'text', name: 'username', autocomplete: 'username', value: 'budget', hidden: true }),
  field('Shared password', h('input', { type: 'password', name: 'password', required: true, autocomplete: 'current-password', autofocus: true })), err, h('button', {}, 'Sign in')));
}

// ---------- shell ----------
const PAGES = { home: ['Home', home], overview: ['Overview', overview], costs: ['Costs', costs], budget: ['Budget', budget], savings: ['Savings', savings] };
function render() {
  if (!S) return app.replaceChildren(login());
  const key = Object.hasOwn(PAGES, location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  document.title = key === 'home' ? 'Budget' : `${PAGES[key][0]} · Budget`;
  app.replaceChildren(
    h('header', {}, h('h1', {}, 'Budget'),
      h('nav', { 'aria-label': 'Pages' }, Object.entries(PAGES).map(([k, [t]]) => h('a', { href: `#${k}`, 'aria-current': k === key ? 'page' : null }, t))),
      h('button', { type: 'button', class: 'quiet', onclick: async () => { try { await api('POST', 'logout', {}); S = null; render(); } catch (e) { toast(e.message); } } }, 'Sign out')),
    h('main', { class: 'tiles' }, PAGES[key][1]().flat(Infinity).filter(Boolean)));
}
addEventListener('hashchange', () => { editing = null; render(); scrollTo(0, 0); });
// Pick up the other person's changes on return, unless something is half-typed.
let touched = false;
app.addEventListener('input', () => { touched = true; });
addEventListener('visibilitychange', async () => {
  if (document.hidden || !S || touched) return;
  try {
    const next = await api('GET', 'state');
    if (!touched && JSON.stringify(next) !== JSON.stringify(S)) { S = next; calc = null; render(); }
  } catch { /* the next save will report a problem */ }
});
new MutationObserver(() => { touched = false; }).observe(app, { childList: true });

try { S = await api('GET', 'state'); } catch { /* signed out */ }
render();
