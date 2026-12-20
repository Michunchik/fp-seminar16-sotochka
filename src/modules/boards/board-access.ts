/**
 * Права на доску — одна чистая функция, чтобы и API, и проверка доступа для
 * board-sync отвечали одинаково, а правила можно было покрыть тестом.
 *
 * - администратор: всё;
 * - владелец (учитель, создавший доску): всё;
 * - ученик из списка: видит; рисует, если учитель разрешил и доска не в архиве;
 * - остальные: ничего.
 */
export interface BoardAccess {
  canRead: boolean;
  canWrite: boolean;
  canManage: boolean;
}

export interface BoardAccessInput {
  ownerId: unknown;
  studentIds: unknown[];
  studentsCanEdit: boolean;
  archivedAt: Date | null;
}

export const NO_ACCESS: BoardAccess = { canRead: false, canWrite: false, canManage: false };

export function boardAccess(user: { _id: unknown; role: string }, board: BoardAccessInput): BoardAccess {
  const me = String(user._id);
  const archived = Boolean(board.archivedAt);

  if (user.role === 'admin') return { canRead: true, canWrite: !archived, canManage: true };
  if (String(board.ownerId) === me) return { canRead: true, canWrite: !archived, canManage: true };
  if (board.studentIds.some((id) => String(id) === me)) {
    return { canRead: true, canWrite: board.studentsCanEdit && !archived, canManage: false };
  }
  return NO_ACCESS;
}
