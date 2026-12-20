import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { DEMO_DURATION_DAYS, daysUntil, demoExpiryFromNow } from '../src/common/demo.constants';

test('демо длится 3 дня', () => {
  assert.equal(DEMO_DURATION_DAYS, 3);
  assert.equal(daysUntil(demoExpiryFromNow()), 3);
});

test('daysUntil: нет срока, прошедшая дата, завтра', () => {
  assert.equal(daysUntil(null), null);
  assert.equal(daysUntil(new Date(Date.now() - 1000)), 0);
  assert.equal(daysUntil(new Date(Date.now() + 60 * 60 * 1000)), 1);
});
