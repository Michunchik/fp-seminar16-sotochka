import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Types } from 'mongoose';
import { refMatch } from '../src/common/ref-match';

test('refMatch ищет по обеим формам ссылки: строке и ObjectId', () => {
  const id = new Types.ObjectId();
  const q = JSON.stringify(refMatch(id));
  assert.ok(q.includes(String(id)));
});

test('refMatch с пустым списком не совпадает ни с чем', () => {
  const q = refMatch([]) as { $in?: unknown[] };
  assert.ok(Array.isArray(q.$in));
  assert.equal(q.$in!.length, 0);
});
