/**
 * Ограничен ли ученик демо-доступом в смысле платных разделов (домашние
 * задания, связь с Telegram).
 *
 * Флаг isDemo один на весь аккаунт, а полный доступ администратор может
 * выдать точечно — открыв ученику курс целиком (fullAccessCourseIds), не
 * снимая isDemo. Такой ученик платный: без этой оговорки учитель видел
 * закреплённого ученика, а выдать ему задание сервер отказывался.
 */
export const isRestrictedDemo = (
  profile?: { isDemo?: boolean; fullAccessCourseIds?: unknown[] } | null,
): boolean => Boolean(profile?.isDemo) && !(profile?.fullAccessCourseIds?.length);
