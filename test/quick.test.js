import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCost, guessCategory } from '../public/quick.js';

test('reads the price and keeps the rest as a note', () => {
  for (const [text, cents, note] of [
    ['24.50 ramen', 2450, 'ramen'], ['ramen 24.50', 2450, 'ramen'], ['$12 lunch', 1200, 'lunch'], ['lunch $ 12', 1200, 'lunch'],
    ['2 pizzas 30', 3000, '2 pizzas'], ['30 pizza for 2', 3000, 'pizza for 2'], ['$5 route 66', 500, 'route 66'],
    ['7-eleven 4', 400, '7-eleven'], ['7up 3', 300, '7up'], ['1,000 rent', 100000, 'rent'], ['.99 gum', 99, 'gum'],
    ['beer 8.', 800, 'beer'], ['18, tacos', 1800, 'tacos'], ['45', 4500, ''], ['ramen', null, 'ramen'], ['', null, ''], ['0 x', null, '0 x'],
  ]) assert.deepEqual(parseCost(text), { cents, note }, text);
});

test('guesses the category, and learns from past choices', () => {
  const cats = ['Rent', 'Utilities', 'Food', 'Going out'].map((name, i) => ({ id: i + 1, name, archived: 0 }));
  const g = (note, entries = [], c = cats) => guessCategory(note, c, entries);
  for (const [note, id] of [['ramen with friends', 4], ["Trader Joe's", 3], ['groceries', 3], ['electric bill', 2], ['december rent', 1], ['going out', 4], ['subway', 4], ["McDonald's", 4], ['Five Guys', 4], ['chick-fil-a', 4], ['In-N-Out', 4], ['Jack in the Box', 4], ['olive garden', 4], ['olive oil', null], ['whole foods', 3], ['7-eleven', 3], ['KFC bucket', 4], ['zzz', null], ['', null]]) assert.equal(g(note), id, note);
  assert.equal(g('coffee beans', [{ category_id: 3, note: 'Coffee beans' }, { category_id: 4, note: 'coffee' }]), 3);
  assert.equal(g('zumba', [{ category_id: null, note: 'zumba' }]), null);
  assert.equal(g('ramen', [], cats.slice(0, 3)), null);
});
