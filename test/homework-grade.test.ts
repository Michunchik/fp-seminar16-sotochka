import 'reflect-metadata';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { ForbiddenException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { Types } from 'mongoose';
import { HomeworkService } from '../src/modules/homework/homework.service';
import { GradeSubmissionDto } from '../src/modules/homework/dto/homework.dto';
import { HomeworkController } from '../src/modules/homework/homework.controller';
import { UserRole } from '../src/schemas/user.schema';

const teacherId = new Types.ObjectId();
const studentId = new Types.ObjectId();
const homeworkId = new Types.ObjectId().toString();

const user = (role: UserRole, id = new Types.ObjectId()) => ({ _id: id, role, fullName: 'Тест' }) as any;
const query = (value: unknown) => ({ select: () => query(value), lean: () => query(value), exec: async () => value });

function makeService(opts: { testId?: unknown; previous?: unknown } = {}) {
  const calls: { update?: any; options?: any; notified?: any; notifyCount: number } = { notifyCount: 0 };
  const homework = { _id: homeworkId, title: 'ДЗ', teacherId, studentIds: [studentId], testId: opts.testId ?? null, snapshotId: null };
  const homeworkModel = { findById: () => query(homework) };
  const submissionModel = {
    findOne: () => query(opts.previous ?? null),
    findOneAndUpdate: async (_f: unknown, update: unknown, options: unknown) => {
      calls.update = update;
      calls.options = options;
      return { grade: (update as any).grade };
    },
  };
  const notifications = { notify: (_id: string, payload: unknown) => {
      calls.notifyCount++;
      calls.notified = payload;
    } };
  const service = new HomeworkService(
    homeworkModel as any, submissionModel as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    {} as any, notifications as any,
  );
  return { service, calls };
}

test('выдавший учитель ставит оценку, ученику уходит уведомление', async () => {
  const { service, calls } = makeService();
  await service.grade(homeworkId, { studentId: studentId.toString(), grade: 5, teacherComment: 'Хорошо' }, user(UserRole.TEACHER, teacherId));
  assert.equal(calls.update.grade, 5);
  assert.equal(String(calls.update.gradedBy), String(teacherId));
  assert.ok(calls.update.gradedAt instanceof Date);
  assert.match(calls.notified.title, /проверено/);
});

test('оценка без сдачи (ДЗ с тестом): запись с submittedAt null и без содержимого', async () => {
  const { service, calls } = makeService({ testId: new Types.ObjectId() });
  await service.grade(homeworkId, { studentId: studentId.toString(), grade: 4 }, user(UserRole.TEACHER, teacherId));
  assert.equal(calls.options.upsert, true);
  assert.equal(calls.update.$setOnInsert.submittedAt, null);
  assert.equal(calls.update.$setOnInsert.textContent, null);
  assert.equal(calls.update.$setOnInsert.fileUrl, null);
});

test('повторное сохранение той же оценки и комментария не шлёт уведомление', async () => {
  const { service, calls } = makeService({ previous: { grade: 5, teacherComment: 'Хорошо' } });
  await service.grade(homeworkId, { studentId: studentId.toString(), grade: 5, teacherComment: ' Хорошо ' }, user(UserRole.TEACHER, teacherId));
  assert.equal(calls.notifyCount, 0);
  await service.grade(homeworkId, { studentId: studentId.toString(), grade: 4, teacherComment: 'Хорошо' }, user(UserRole.TEACHER, teacherId));
  assert.equal(calls.notifyCount, 1);
});

test('админ может оценить чужое задание', async () => {
  const { service } = makeService();
  const res = await service.grade(homeworkId, { studentId: studentId.toString(), grade: 4 }, user(UserRole.ADMIN));
  assert.equal(res.grade, 4);
});

test('другой учитель получает 403', async () => {
  const { service } = makeService();
  await assert.rejects(
    service.grade(homeworkId, { studentId: studentId.toString(), grade: 5 }, user(UserRole.TEACHER)),
    ForbiddenException,
  );
});

test('оценка вне шкалы 2-5 отклоняется на сервисе', async () => {
  const { service } = makeService();
  for (const grade of [1, 6, 3.5]) {
    await assert.rejects(
      service.grade(homeworkId, { studentId: studentId.toString(), grade }, user(UserRole.TEACHER, teacherId)),
      /от 2 до 5/,
    );
  }
});

test('DTO: оценка вне 2-5 и длинный комментарий дают ошибку валидации (400)', async () => {
  const bad = async (body: object) => (await validate(plainToInstance(GradeSubmissionDto, body))).length;
  assert.ok((await bad({ grade: 1 })) > 0);
  assert.ok((await bad({ grade: 6 })) > 0);
  assert.ok((await bad({ grade: 4, teacherComment: 'x'.repeat(2001) })) > 0);
  assert.equal(await bad({ grade: 4, teacherComment: 'ок' }), 0);
});

test('ученику эндпоинты оценки закрыты ролями (403 через RolesGuard)', () => {
  for (const name of ['grade', 'gradeSubmission', 'update', 'remove']) {
    const roles = Reflect.getMetadata('roles', (HomeworkController.prototype as any)[name]);
    assert.ok(Array.isArray(roles), `${name}: нет @Roles`);
    assert.ok(!roles.includes(UserRole.STUDENT), `${name}: доступен ученику`);
  }
});
