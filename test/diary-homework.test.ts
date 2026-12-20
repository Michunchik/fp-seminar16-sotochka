import 'reflect-metadata';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Types } from 'mongoose';
import { DiaryService } from '../src/modules/diary/diary.service';
import { msk } from '../src/common/msk';
import { hasRealWork } from '../src/modules/homework/homework-work';
import { UserRole } from '../src/schemas/user.schema';

const query = (value: unknown) => {
  const q: any = { select: () => q, sort: () => q, limit: () => q, populate: () => q, lean: () => q, exec: async () => value };
  return q;
};

const studentId = new Types.ObjectId();
const teacherId = new Types.ObjectId();
const testId = new Types.ObjectId();
const day = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * day);

function makeService(opts: { homework: any[]; subs?: any[]; attempts?: any[]; snapAttempts?: any[] }) {
  const homeworkModel = { find: () => query(opts.homework) };
  const submissionModel = { find: () => query(opts.subs ?? []) };
  const attemptModel = {
    find: (f: any) => query(f?.status ? (opts.attempts ?? []) : []),
  };
  // два запроса к TestAttempt: период дневника (есть createdAt) и ДЗ-тесты (есть testId)
  const testAttemptModel = { find: (f: any) => query(f?.testId ? (opts.snapAttempts ?? []) : []) };
  const snapshotModel = { find: () => query([]) };
  const userModel = {
    findById: () => query({ _id: studentId, fullName: 'Ученик', role: UserRole.STUDENT }),
    find: () => query([{ _id: teacherId, fullName: 'Учитель' }]),
  };
  const integration = { findLessonsForStudent: async () => [], boundStudentIds: async () => new Set() };
  return new (DiaryService as any)(
    homeworkModel, submissionModel, attemptModel, testAttemptModel, snapshotModel, userModel, integration,
  ) as DiaryService;
}

const student = { _id: studentId, role: UserRole.STUDENT, studentProfile: {} } as any;
const hw = (extra: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(), title: 'ДЗ', teacherId, studentIds: [studentId], testId: null, snapshotId: null,
  dueDate: iso(-3), createdAt: iso(-5), ...extra,
});

async function hwEntry(opts: Parameters<typeof makeService>[0]) {
  const res = await makeService(opts).get(student);
  return { entry: res.entries.find((e) => e.kind === 'homework') as any, stats: res.stats.homework };
}

test('hasRealWork: пустая оценка не работа, тест и текст - работа', () => {
  assert.equal(hasRealWork(null, null), false);
  assert.equal(hasRealWork({ submittedAt: null, textContent: '', fileUrl: null }, null), false);
  assert.equal(hasRealWork({ submittedAt: null }, { score: 1 }), true);
  assert.equal(hasRealWork({ submittedAt: new Date() }, null), true);
  assert.equal(hasRealWork({ submittedAt: null, textContent: 'ответ' }, null), true);
  assert.equal(hasRealWork({ submittedAt: null, fileUrl: '/f.pdf' }, null), true);
});

test('дневник: оценка без работы - «Оценено», не сдано и не просрочено', async () => {
  const h = hw();
  const { entry, stats } = await hwEntry({ homework: [h], subs: [{ homeworkId: h._id, grade: 4, submittedAt: null }] });
  assert.equal(entry.state, 'graded');
  assert.equal(entry.grade, 4);
  assert.equal(entry.overdue, false);
  assert.equal(stats.submitted, 0);
  assert.equal(stats.overdue, 0);
});

test('дневник: оценка с настоящей сдачей считается сданной', async () => {
  const h = hw();
  const { entry, stats } = await hwEntry({
    homework: [h], subs: [{ homeworkId: h._id, grade: 5, submittedAt: iso(-4) }],
  });
  assert.equal(entry.state, 'graded');
  assert.equal(stats.submitted, 1);
});

test('дневник: тест пройден без текста - «сдано», не просрочено', async () => {
  const h = hw({ testId });
  const { entry, stats } = await hwEntry({ homework: [h], attempts: [{ testId }] });
  assert.equal(entry.state, 'submitted');
  assert.equal(entry.overdue, false);
  assert.equal(stats.submitted, 1);
});

test('дневник: пройденный вариант тренажёра тоже работа', async () => {
  const h = hw({ snapshotId: 'snap-1' });
  const { entry } = await hwEntry({ homework: [h], snapAttempts: [{ testId: 'snap-1' }] });
  assert.equal(entry.state, 'submitted');
  assert.equal(entry.overdue, false);
});

test('дневник: ничего не сделано и срок прошёл - просрочено; срок сегодня - ещё нет', async () => {
  const past = await hwEntry({ homework: [hw()] });
  assert.equal(past.entry.state, 'todo');
  assert.equal(past.entry.overdue, true);
  assert.equal(past.stats.overdue, 1);

  const today = await hwEntry({ homework: [hw({ dueDate: new Date() })] });
  assert.equal(today.entry.overdue, false);
});

test('дневник: старый срок в UTC-полночь - тот же календарный день', async () => {
  const midnight = new Date(`${msk(new Date()).date}T00:00:00.000Z`);
  const { entry } = await hwEntry({ homework: [hw({ dueDate: midnight })] });
  assert.equal(entry.overdue, false);
});
