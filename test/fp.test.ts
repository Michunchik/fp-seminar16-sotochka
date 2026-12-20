import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { frequenciesBy, groupBy, iterateWhile, mapValues, pluck, sumBy, uniq } from '../src/common/fp';
import { addDays } from '../src/common/week';

test('groupBy: группы по ключу, порядок внутри сохранён, аргумент не тронут', () => {
  const xs = [1, 2, 3, 4, 5];
  const frozen = Object.freeze([...xs]);
  assert.deepEqual(groupBy(frozen, (n) => (n % 2 ? 'odd' : 'even')), { odd: [1, 3, 5], even: [2, 4] });
  assert.deepEqual(groupBy([], () => 'x'), {});
});

test('frequenciesBy: счётчики по ключу', () => {
  assert.deepEqual(frequenciesBy(['a', 'bb', 'cc', 'd'], (s) => String(s.length)), { 1: 2, 2: 2 });
});

test('pluck и uniq', () => {
  const rows = [{ d: '2026-12-01' }, { d: '2026-12-02' }, { d: '2026-12-01' }];
  assert.deepEqual(pluck(rows, 'd'), ['2026-12-01', '2026-12-02', '2026-12-01']);
  assert.deepEqual(uniq(pluck(rows, 'd')), ['2026-12-01', '2026-12-02']);
});

test('mapValues: те же ключи, новые значения', () => {
  assert.deepEqual(mapValues({ a: [1, 2], b: [3] }, (v, k) => `${k}:${v.length}`), { a: 'a:2', b: 'b:1' });
});

test('sumBy: сумма по ключевой функции, пустой массив — 0', () => {
  assert.equal(sumBy([{ a: 2 }, { a: 3 }], (x) => x.a), 5);
  assert.equal(sumBy([], () => 1), 0);
});

test('iterateWhile: range как частный случай и шаг по датам', () => {
  assert.deepEqual(iterateWhile(0, (n) => n + 1, (n) => n < 4), [0, 1, 2, 3]);
  assert.deepEqual(iterateWhile(5, (n) => n + 1, (n) => n < 5), []);
  assert.deepEqual(
    iterateWhile('2026-12-07', (d) => addDays(d, 7), (d) => d <= '2026-12-21'),
    ['2026-12-07', '2026-12-14', '2026-12-21'],
  );
});
