import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { AttemptsService } from '../src/modules/attempts/attempts.service';
import { AttemptsController } from '../src/modules/attempts/attempts.controller';

function makeService(rows: any[], seen: { filter?: any }) {
  const model = {
    find: (filter: any) => {
      seen.filter = filter;
      const q: any = {
        sort: () => q, limit: () => q, select: () => q, lean: () => q,
        exec: async () => rows.filter((r) => r.userId === filter.userId && (!filter.testId || filter.testId.$in.includes(r.testId))),
      };
      return q;
    },
  };
  const nul = null as any;
  return new AttemptsService(nul, nul, nul, nul, nul, model as any, nul, nul);
}

const d = (s: string) => new Date(s);
const rows = [
  { userId: 'me', testId: 't_a', score: 3, maxScore: 5, percentage: 60, createdAt: d('2026-11-02') },
  { userId: 'me', testId: 't_a', score: 5, maxScore: 5, percentage: 100, createdAt: d('2026-11-01') },
  { userId: 'other', testId: 't_a', score: 1, maxScore: 5, percentage: 20, createdAt: d('2026-11-03') },
  { userId: 'me', testId: 't_b', score: 2, maxScore: 4, percentage: 50, createdAt: d('2026-11-01') },
];

test('мои результаты: фильтр только по userId из токена, чужие не попадают', async () => {
  const seen: any = {};
  const res = await makeService(rows, seen).findMyLatest({ _id: 'me' } as any);
  assert.equal(seen.filter.userId, 'me');
  assert.equal(res.length, 2);
  const a = res.find((r) => r.testId === 't_a');
  assert.equal(a.percentage, 60);
  assert.equal(a.best.percentage, 100);
  assert.equal(a.attemptsCount, 2);
});

test('мои результаты: testIds сужают выборку', async () => {
  const seen: any = {};
  const res = await makeService(rows, seen).findMyLatest({ _id: 'me' } as any, [' t_b ', '']);
  assert.deepEqual(seen.filter.testId, { $in: ['t_b'] });
  assert.deepEqual(res.map((r) => r.testId), ['t_b']);
});

test('контроллер разбирает testIds через запятую', async () => {
  let got: any;
  const c = new AttemptsController({ findMyLatest: async (_u: any, ids: any) => (got = ids) } as any);
  await c.findMyLatest({ _id: 'me' } as any, 't_a,t_b');
  assert.deepEqual(got, ['t_a', 't_b']);
});
