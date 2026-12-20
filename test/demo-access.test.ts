import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { isRestrictedDemo } from '../src/common/demo-access';

test('обычный ученик не ограничен', () => {
  assert.equal(isRestrictedDemo({ isDemo: false }), false);
  assert.equal(isRestrictedDemo({}), false);
  assert.equal(isRestrictedDemo(null), false);
  assert.equal(isRestrictedDemo(undefined), false);
});

test('демо без открытых курсов ограничен', () => {
  assert.equal(isRestrictedDemo({ isDemo: true }), true);
  assert.equal(isRestrictedDemo({ isDemo: true, fullAccessCourseIds: [] }), true);
});

// Регрессия: Варя Захлестных — isDemo, но математика ОГЭ открыта целиком;
// ДЗ ей выдать не давали, пока проверялся один isDemo.
test('демо с открытым курсом не ограничен', () => {
  assert.equal(isRestrictedDemo({ isDemo: true, fullAccessCourseIds: ['6a85c16519f9586cef85731e'] }), false);
});
