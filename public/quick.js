// Reads a one-line cost like "24.50 ramen" and guesses its category.

/** @returns {{cents: number|null, note: string}} */
export function parseCost(text) {
  // Numbers stuck to letters ("7up", "7-eleven") aren't prices.
  const found = [...text.matchAll(/(?<![\w.,-])(\$\s*)?(\d{1,3}(?:,\d{3})+|\d+)?(\.\d{1,2})?(?![\w-]|[.,]\d)/g)]
    .filter((m) => m[2] || m[3])
    .map((m) => ({ at: m.index, len: m[0].length, sure: m[1] ? 2 : m[3] ? 1 : 0, cents: Math.round(Number(`${(m[2] ?? '0').replaceAll(',', '')}${m[3] ?? ''}`) * 100) }))
    .filter((m) => m.cents > 0);
  // Best is "$24", then "24.50", then the biggest number, so "2 pizzas 30" is $30.
  const best = found.sort((x, y) => y.sure - x.sure || y.cents - x.cents)[0];
  if (!best) return { cents: null, note: text.trim() };
  return { cents: best.cents, note: `${text.slice(0, best.at)} ${text.slice(best.at + best.len)}`.replace(/\s+/g, ' ').replace(/^[\s,.:-]+|[\s,.:-]+$/g, '') };
}

// [what the category might be called, words that point to it]. More specific groups come first.
const HINTS = [
  [/utilit|bill/, 'electric electricity power water sewer trash internet wifi comcast xfinity spectrum verizon att tmobile heating utility utilities'],
  [/phone/, 'phone mobile verizon att tmobile'],
  [/car|transport|gas|travel/, 'gas fuel shell chevron exxon uber lyft taxi bus train metro parking toll mechanic'],
  [/pet/, 'pet pets vet dog cat kibble litter petco petsmart chewy'],
  [/health|medical/, 'doctor dentist pharmacy medicine prescription cvs walgreens copay'],
  [/subscri|entertain|fun/, 'netflix spotify hulu disney subscription game games'],
  [/going out|eating out|dining|restaurant|date/, 'restaurant dinner lunch brunch breakfast bar bars beer beers drinks drink cocktail cocktails wine pub brewery cafe coffee starbucks latte ramen sushi pizza pizzas burger burgers taco tacos burrito thai chinese indian mexican pho bbq chipotle mcdonalds doordash ubereats grubhub takeout movie movies cinema concert show date bowling dessert icecream tip'],
  [/food|grocer/, 'grocery groceries supermarket walmart target costco aldi kroger safeway publix wegmans traderjoes trader wholefoods heb instacart milk eggs bread cheese meat chicken beef fruit vegetables veggies snacks rice pasta cereal food'],
  [/rent|mortgage|housing/, 'rent landlord lease mortgage'],
];
const words = (s) => s.toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !['the', 'and', 'for', 'with', 'from'].includes(w));

/** The category id, or null when nothing in the text points to one. */
export function guessCategory(note, categories, entries) {
  const live = categories.filter((c) => !c.archived);
  const said = words(note);
  if (!said.length) return null;

  // What you chose before for the same words wins. Entries are newest first.
  let best = null, top = 0;
  for (const e of entries) {
    if (!live.some((c) => c.id === e.category_id)) continue;
    const old = words(e.note);
    const n = said.filter((w) => old.includes(w)).length;
    if (n > top) { top = n; best = e.category_id; }
  }
  if (best) return best;

  const named = live.find((c) => { const w = words(c.name); return w.length && w.every((x) => said.includes(x)); });
  if (named) return named.id;
  for (const [name, hints] of HINTS) {
    const list = hints.split(' ');
    const cat = said.some((w) => list.includes(w)) && live.find((c) => name.test(c.name.toLowerCase()));
    if (cat) return cat.id;
  }
  return null;
}
