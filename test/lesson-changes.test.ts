import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { diffLessons, type LessonSnap } from '../src/modules/integration/lesson-changes';

const TODAY = '2026-09-20';
const lesson = (over: Partial<LessonSnap> = {}): LessonSnap => ({
  externalId: 'l1',
  studentId: 's1',
  date: '2026-09-22',
  startTime: '16:00',
  endTime: '17:00',
  subject: 'Математика',
  homeworkText: '',
  ...over,
});

test('первая заливка (в базе пусто) молчит', () => {
  assert.deepEqual(diffLessons([], [lesson(), lesson({ externalId: 'l2' })], TODAY), []);
});

test('без изменений — нет событий', () => {
  assert.deepEqual(diffLessons([lesson()], [lesson()], TODAY), []);
});

test('новое будущее занятие — «new», прошедшее — молчим', () => {
  const prev = [lesson()];
  const events = diffLessons(prev, [lesson(), lesson({ externalId: 'l2', date: '2026-09-25' })], TODAY);
  assert.deepEqual(events.map((e) => e.kind), ['new']);
  assert.deepEqual(diffLessons(prev, [lesson(), lesson({ externalId: 'l3', date: '2026-09-01' })], TODAY), []);
});

test('перенос по времени и по дню', () => {
  const byTime = diffLessons([lesson()], [lesson({ startTime: '18:00', endTime: '19:00' })], TODAY);
  assert.deepEqual(byTime.map((e) => e.kind), ['moved']);
  const byDay = diffLessons([lesson()], [lesson({ date: '2026-09-23' })], TODAY);
  assert.deepEqual(byDay.map((e) => e.kind), ['moved']);
});

test('новое или изменённое домашнее задание', () => {
  const added = diffLessons([lesson()], [lesson({ homeworkText: 'стр. 5' })], TODAY);
  assert.deepEqual(added.map((e) => e.kind), ['homework']);
  const edited = diffLessons([lesson({ homeworkText: 'стр. 5' })], [lesson({ homeworkText: 'стр. 6' })], TODAY);
  assert.deepEqual(edited.map((e) => e.kind), ['homework']);
  // очистка ДЗ — не повод для уведомления
  assert.deepEqual(diffLessons([lesson({ homeworkText: 'стр. 5' })], [lesson()], TODAY), []);
});

test('отмена будущего занятия; прошедшего — нет', () => {
  const other = lesson({ externalId: 'l2' });
  const cancelled = diffLessons([lesson(), other], [other], TODAY);
  assert.deepEqual(cancelled.map((e) => e.kind), ['cancelled']);
  const past = lesson({ externalId: 'l9', date: '2026-09-10' });
  assert.deepEqual(diffLessons([past, other], [other], TODAY), []);
});

test('пустой срез не считается отменой всего', () => {
  assert.deepEqual(diffLessons([lesson()], [], TODAY), []);
});

test('привязка ученика к уже существующему занятию не уведомляет', () => {
  const unlinked = lesson({ studentId: null });
  assert.deepEqual(diffLessons([unlinked], [lesson({ homeworkText: 'x' })], TODAY), []);
});

test('занятие без привязанного ученика никого не уведомляет', () => {
  const stray = lesson({ externalId: 'l5', studentId: null });
  assert.deepEqual(diffLessons([lesson()], [lesson(), stray], TODAY), []);
});
