import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Attempt, AttemptSchema } from '../../schemas/attempt.schema';
import { Test, TestSchema } from '../../schemas/test.schema';
import { Group, GroupSchema } from '../../schemas/group.schema';
import { Course, CourseSchema } from '../../schemas/course.schema';
import { Topic, TopicSchema } from '../../schemas/topic.schema';
import { Lesson, LessonSchema } from '../../schemas/lesson.schema';
import { User, UserSchema } from '../../schemas/user.schema';
import { AttemptsService } from './attempts.service';
import { AttemptsController } from './attempts.controller';
import { TestAttempt, TestAttemptSchema } from '../../schemas/test-attempt.schema';
import { Homework, HomeworkSchema } from '../../schemas/homework.schema';
import { TestsService } from '../tests/tests.service';

/**
 * TestsService заведён провайдером и здесь, отдельным экземпляром от того,
 * что в TestsModule, — TestsModule импортирует AttemptsModule (тестам нужен
 * AttemptsService для start/submit), и обратный импорт был бы циклическим.
 * Поэтому TestsService нужны собственные модели: те же, что в TestsModule
 * (Course/Topic/Lesson — для findAssignable, цепочка урок→тема→курс). Забыть
 * здесь одну из моделей TestsService — рабочий `nest build`, но краш при
 * старте: DI-граф проверяется только в рантайме.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Attempt.name, schema: AttemptSchema },
      { name: Test.name, schema: TestSchema },
      { name: Group.name, schema: GroupSchema },
      { name: Course.name, schema: CourseSchema },
      { name: Topic.name, schema: TopicSchema },
      { name: Lesson.name, schema: LessonSchema },
      { name: User.name, schema: UserSchema },
      { name: Homework.name, schema: HomeworkSchema },
      { name: TestAttempt.name, schema: TestAttemptSchema },
    ]),
  ],
  controllers: [AttemptsController],
  providers: [AttemptsService, TestsService],
  exports: [AttemptsService],
})
export class AttemptsModule {}
