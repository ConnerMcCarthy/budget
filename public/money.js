// Budget maths, shared by the browser, the server and the tests. All money is in whole cents.
export const WEEKS_PER_MONTH = 52 / 12;
const PER_MONTH = { week: WEEKS_PER_MONTH, month: 1, year: 1 / 12 };

/** What a budget line costs per month, e.g. $50, 2 times a week. */
export const monthly = (c) => Math.round(c.cents * c.times * PER_MONTH[c.per]);

export const grossMonthly = (p) => Math.round(p.rate_cents * p.hours * WEEKS_PER_MONTH);
export const takeHome = (p) => Math.round(grossMonthly(p) * (1 - p.tax_pct / 100));

/** Person A's fraction by hourly rate alone; hours worked don't count. Even split if neither has a rate. */
export function incomeRatio(a, b) {
  const total = a.rate_cents + b.rate_cents;
  return total > 0 ? a.rate_cents / total : 0.5;
}

/** Person A's fraction of a cost, given its split rule. */
export function ratioFor(rule, a, b) {
  return { a: 1, b: 0, half: 0.5 }[rule] ?? incomeRatio(a, b);
}

/** Splits cents into [a, b] that always add back up to the total. */
export function split(cents, ratio) {
  const a = Math.round(cents * ratio);
  return [a, cents - a];
}

/** Positive: B owes A. Negative: A owes B. Joint-account costs don't count. */
export function balance(entries) {
  let n = 0;
  for (const e of entries) {
    if (e.paid_by === 'a') n += e.cents - e.a_cents;
    else if (e.paid_by === 'b') n -= e.a_cents;
  }
  return n;
}

export function summary({ people: [a, b], categories, goals }) {
  const live = categories.filter((c) => !c.archived);
  const income = [takeHome(a), takeHome(b)];
  const costs = [0, 0];
  let essentials = 0;
  for (const c of live) {
    const m = monthly(c);
    const [x, y] = split(m, ratioFor(c.split, a, b));
    costs[0] += x; costs[1] += y;
    if (c.essential) essentials += m;
  }
  const saving = split(goals.reduce((t, g) => t + (goalLeft(g, essentials) > 0 ? g.monthly_cents : 0), 0), incomeRatio(a, b));
  const sum = (p) => p[0] + p[1];
  return {
    income, costs, saving, essentials,
    totalIncome: sum(income), totalCosts: sum(costs), totalSaving: sum(saving),
    beforeSaving: sum(income) - sum(costs),
    free: [0, 1].map((i) => income[i] - costs[i] - saving[i]),
  };
}

/** A goal's target is a fixed amount, or a number of months of essential costs. */
export const goalTarget = (g, essentials) => (g.months ? Math.round(g.months * essentials) : g.target_cents);
export const goalLeft = (g, essentials) => Math.max(0, goalTarget(g, essentials) - g.saved_cents);
export function goalMonths(g, essentials, perMonth = g.monthly_cents) {
  const left = goalLeft(g, essentials);
  return left === 0 ? 0 : perMonth > 0 ? Math.ceil(left / perMonth) : null;
}

/** Shares a monthly total between unfinished goals, keeping their current proportions. */
export function spreadSaving(goals, essentials, total) {
  const open = goals.filter((g) => goalLeft(g, essentials) > 0);
  const now = open.reduce((t, g) => t + g.monthly_cents, 0);
  let used = 0;
  return open.map((g, i) => {
    const cents = i === open.length - 1 ? total - used
      : Math.round(total * (now ? g.monthly_cents / now : 1 / open.length));
    used += cents;
    return { id: g.id, monthly_cents: cents };
  });
}
