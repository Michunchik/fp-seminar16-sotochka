import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { validate } from 'class-validator';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { UsersService } from '../src/modules/users/users.service';
import { UsersController } from '../src/modules/users/users.controller';
import { UpdateStudentExamDto } from '../src/modules/users/dto/create-user.dto';
import { ExamType, UserRole } from '../src/schemas/user.schema';
import { ROLES_KEY } from '../src/common/decorators/roles.decorator';

for (const [before, after] of [[ExamType.OGE, ExamType.EGE], [ExamType.EGE, ExamType.OGE]]) {
  test(`смена ${before} → ${after} сохраняет остальные поля профиля`, async () => {
    let saves = 0;
    const studentProfile = {
      examType: before, gradeLevel: 9, parentId: 'parent', isDemo: true,
      demoCourseIds: ['demo'], fullAccessCourseIds: ['full'],
      teacherIds: ['teacher'], interestedSubjects: ['Математика'],
    };
    const expected = { ...studentProfile, examType: after };
    const user = { role: UserRole.STUDENT, studentProfile, save: async () => { saves++; } };
    const service = new UsersService({ findById: () => ({ exec: async () => user }) } as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any);
    const result = await service.setStudentExam('student', after);
    assert.equal(result, user);
    assert.deepEqual(result.studentProfile, expected);
    assert.equal(saves, 1);
  });
}
for (const user of [{ role: UserRole.TEACHER }, { role: UserRole.ADMIN }, { role: UserRole.STUDENT }]) {
  test(`нельзя сменить экзамен без профиля ученика (${user.role})`, async () => {
    const service = new UsersService({ findById: () => ({ exec: async () => user }) } as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any);
    await assert.rejects(service.setStudentExam('user', ExamType.EGE), BadRequestException);
  });
}
test('несуществующий пользователь возвращает 404', async () => {
  const service = new UsersService({ findById: () => ({ exec: async () => null }) } as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any, null as any);
  await assert.rejects(service.setStudentExam('missing', ExamType.EGE), NotFoundException);
});
test('DTO принимает только EGE/OGE и требует значение', async () => {
  for (const value of ['EGE', 'OGE', 'ЕГЭ', '', null, undefined, 'OTHER']) {
    const dto = Object.assign(new UpdateStudentExamDto(), { examType: value });
    const errors = await validate(dto);
    assert.equal(errors.length === 0, value === 'EGE' || value === 'OGE');
  }
});
test('endpoint смены экзамена доступен только администратору', () => {
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY, UsersController.prototype.setStudentExam), [UserRole.ADMIN]);
});
