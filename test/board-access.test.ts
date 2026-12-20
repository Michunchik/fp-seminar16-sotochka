import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { boardAccess } from '../src/modules/boards/board-access';

const T = '6a85c16519f9586cef85731e';
const S = '6a85c100de823bcaecbf3bb5';
const X = '6a85c100de823bcaecbf3bb6';
const board = (over: Partial<Parameters<typeof boardAccess>[1]> = {}) => ({
  ownerId: T,
  studentIds: [S],
  studentsCanEdit: true,
  archivedAt: null,
  ...over,
});

test('владелец управляет и рисует', () => {
  assert.deepEqual(boardAccess({ _id: T, role: 'teacher' }, board()), { canRead: true, canWrite: true, canManage: true });
});

test('ученик рисует, только если учитель разрешил', () => {
  assert.deepEqual(boardAccess({ _id: S, role: 'student' }, board()), { canRead: true, canWrite: true, canManage: false });
  assert.deepEqual(boardAccess({ _id: S, role: 'student' }, board({ studentsCanEdit: false })), {
    canRead: true,
    canWrite: false,
    canManage: false,
  });
});

test('чужой ученик и чужой учитель не видят доску', () => {
  assert.equal(boardAccess({ _id: X, role: 'student' }, board()).canRead, false);
  assert.equal(boardAccess({ _id: X, role: 'teacher' }, board()).canRead, false);
});

test('архив: все только читают, админ видит всё', () => {
  const archived = board({ archivedAt: new Date() });
  assert.equal(boardAccess({ _id: S, role: 'student' }, archived).canWrite, false);
  assert.equal(boardAccess({ _id: T, role: 'teacher' }, archived).canWrite, false);
  assert.deepEqual(boardAccess({ _id: X, role: 'admin' }, board()), { canRead: true, canWrite: true, canManage: true });
});
