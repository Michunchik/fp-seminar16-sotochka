import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { msk } from '../src/common/msk';

test('вечер по UTC — уже следующие сутки в Москве', () => {
  assert.deepEqual(msk(new Date('2026-09-20T21:30:00Z')), { date: '2026-09-21', time: '00:30' });
});

test('полдень по UTC — 15:00 того же дня в Москве', () => {
  assert.deepEqual(msk(new Date('2026-09-20T12:00:00Z')), { date: '2026-09-20', time: '15:00' });
});

test('полночь по Москве пишется 00:00, а не 24:00', () => {
  assert.equal(msk(new Date('2026-09-20T21:00:00Z')).time, '00:00');
});
