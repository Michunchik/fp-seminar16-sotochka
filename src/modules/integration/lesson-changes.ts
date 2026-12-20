/**
 * Что изменилось в расписании ученика между двумя срезами из Telegram.
 *
 * Чистая функция: сравнивает прежнее состояние базы с только что пришедшим
 * срезом и говорит, о чём стоит уведомить ученика. Правила выбраны так, чтобы
 * колокольчик не засыпал людей:
 *  - первая заливка (в базе ещё ничего нет) молчит;
 *  - пустой срез не считается «отменой всего» — скорее сбой источника;
 *  - занятие, которое только что привязали к ученику, не уведомляет: иначе
 *    привязка выдала бы ему лавину «новых занятий»;
 *  - о прошедших занятиях не сообщаем.
 */
export interface LessonSnap {
  externalId: string;
  /** Аккаунт ученика на платформе; null — ученик ещё не привязан. */
  studentId: string | null;
  date: string;
  startTime: string;
  endTime: string;
  subject: string | null;
  homeworkText: string;
}

export type LessonEvent =
  | { kind: 'new'; studentId: string; lesson: LessonSnap }
  | { kind: 'moved'; studentId: string; lesson: LessonSnap; before: LessonSnap }
  | { kind: 'homework'; studentId: string; lesson: LessonSnap }
  | { kind: 'cancelled'; studentId: string; lesson: LessonSnap };

export function diffLessons(prev: LessonSnap[], next: LessonSnap[], today: string): LessonEvent[] {
  if (prev.length === 0) return [];

  const before = new Map(prev.map((l) => [l.externalId, l]));
  const events: LessonEvent[] = [];

  for (const lesson of next) {
    if (!lesson.studentId) continue;
    const old = before.get(lesson.externalId);

    if (!old) {
      if (lesson.date >= today) events.push({ kind: 'new', studentId: lesson.studentId, lesson });
      continue;
    }
    // раньше не был привязан или был привязан к другому — это не изменение занятия
    if (old.studentId !== lesson.studentId) continue;

    const moved = old.date !== lesson.date || old.startTime !== lesson.startTime || old.endTime !== lesson.endTime;
    if (moved && (lesson.date >= today || old.date >= today)) {
      events.push({ kind: 'moved', studentId: lesson.studentId, lesson, before: old });
    }
    if (lesson.homeworkText.trim() && lesson.homeworkText !== old.homeworkText) {
      events.push({ kind: 'homework', studentId: lesson.studentId, lesson });
    }
  }

  if (next.length > 0) {
    const stillThere = new Set(next.map((l) => l.externalId));
    for (const old of prev) {
      if (!stillThere.has(old.externalId) && old.studentId && old.date >= today) {
        events.push({ kind: 'cancelled', studentId: old.studentId, lesson: old });
      }
    }
  }
  return events;
}
