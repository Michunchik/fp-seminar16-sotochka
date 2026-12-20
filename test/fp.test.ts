import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { frequenciesBy, groupBy, mapValues, pluck, uniq } from '../src/common/fp';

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
