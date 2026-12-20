import { Injectable } from '@nestjs/common';
import { AbilityBuilder, createMongoAbility, MongoAbility } from '@casl/ability';
import { UserDocument, UserRole } from '../schemas/user.schema';

export type Actions = 'manage' | 'create' | 'read' | 'update' | 'delete' | 'grade';

export type Subjects =
  | 'User'
  | 'Group'
  | 'Course'
  | 'Topic'
  | 'Lesson'
  | 'Test'
  | 'Attempt'
  | 'Homework'
  | 'HomeworkSubmission'
  | 'ScheduleEvent'
  | 'TopicProgress'
  | 'all';

export type AppAbility = MongoAbility<[Actions, Subjects]>;

/**
 * @casl/ability при чисто строковых Subjects (без class-based detection)
 * выводит тип conditions в can() как MongoQuery<never> и ругается на любой
 * литерал вида { teacherId: ... }. Это известная шероховатость типизации
 * библиотеки, не ошибка логики — на рантайм-проверку CASL это не влияет,
 * поэтому явно приводим тип условий здесь же, в одном месте.
 */
function cond(conditions: Record<string, unknown>) {
  return conditions as never;
}

/**
 * Правила строятся один раз на запрос (в PoliciesGuard) исходя из роли
 * пользователя из JWT. Условия (`{ teacherId: user._id }` и т.п.) сверяются
 * CASL против реального документа, который сервис передаёт в ability.can(...).
 */
@Injectable()
export class CaslAbilityFactory {
  createForUser(user: Pick<UserDocument, '_id' | 'role'>): AppAbility {
    const { can, cannot, build } = new AbilityBuilder<AppAbility>(createMongoAbility);
    const userId = user._id.toString();

    switch (user.role) {
      case UserRole.ADMIN:
        can('manage', 'all');
        break;

      case UserRole.TEACHER:
        can('read', 'all');
        can(['create', 'update', 'delete'], ['Course', 'Topic', 'Lesson', 'Test']);
        can(['create', 'update', 'delete'], 'Group', cond({ teacherId: userId }));
        can(['create', 'update', 'delete'], 'ScheduleEvent', cond({ teacherId: userId }));
        can('create', 'Homework', cond({ teacherId: userId }));
        can('update', 'Homework', cond({ teacherId: userId }));
        can('grade', 'HomeworkSubmission');
        can('grade', 'Attempt'); // проверка эссе
        cannot('manage', 'User');
        break;

      case UserRole.STUDENT:
        can('read', ['Course', 'Topic', 'Lesson', 'Test']);
        can('create', 'Attempt', cond({ studentId: userId }));
        can('read', 'Attempt', cond({ studentId: userId }));
        can('create', 'HomeworkSubmission', cond({ studentId: userId }));
        can('read', 'HomeworkSubmission', cond({ studentId: userId }));
        can('read', 'TopicProgress', cond({ studentId: userId }));
        can('read', 'ScheduleEvent');
        cannot('grade', 'all');
        break;
    }

    return build();
  }
}
