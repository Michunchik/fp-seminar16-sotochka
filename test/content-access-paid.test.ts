import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ContentAccessService } from '../src/modules/content/content-access.service';

const A = '6a85c16519f9586cef85731e';
const B = '6a85c100de823bcaecbf3bb5';

const course = (subject = 'math', isPublished = true) => ({
  findById: () => ({ select: () => ({ lean: () => ({ exec: async () => ({ subject, isPublished }) }) }) }),
});
const make = () => new ContentAccessService(course() as never, null as never, null as never);
const student = (profile: Record<string, unknown>) =>
  ({ role: 'student', studentProfile: profile }) as never;

test('по предметам: виден только курс из списка', async () => {
  const s = make();
  const u = student({ isDemo: false, restrictToCourses: true, fullAccessCourseIds: [A] });
  assert.deepEqual([...s.paidCourseScope(u)!], [A]);
  assert.equal(await s.isCourseVisible(u, A), true);
  assert.equal(await s.isCourseVisible(u, B), false);
  assert.deepEqual(s.courseFilterFor(u), { isPublished: true, _id: { $in: [A] } });
});

test('по предметам: пустой список - ничего не видно', async () => {
  const s = make();
  const u = student({ isDemo: false, restrictToCourses: true, fullAccessCourseIds: [] });
  assert.equal(await s.isCourseVisible(u, A), false);
  assert.deepEqual(s.courseFilterFor(u), { isPublished: true, _id: { $in: [] } });
});

test('поле отсутствует или false - полный доступ', async () => {
  const s = make();
  for (const p of [{ isDemo: false }, { isDemo: false, restrictToCourses: false, fullAccessCourseIds: [A] }]) {
    const u = student(p);
    assert.equal(s.paidCourseScope(u), null);
    assert.equal(await s.isCourseVisible(u, B), true);
    assert.deepEqual(s.courseFilterFor(u), { isPublished: true });
  }
});

test('демо и не ученик не затрагиваются paidCourseScope', () => {
  const s = make();
  assert.equal(s.paidCourseScope(student({ isDemo: true, restrictToCourses: true, fullAccessCourseIds: [A] })), null);
  assert.equal(s.paidCourseScope({ role: 'admin', studentProfile: undefined } as never), null);
});
