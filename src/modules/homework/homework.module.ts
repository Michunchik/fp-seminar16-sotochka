import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Homework, HomeworkSchema } from '../../schemas/homework.schema';
import { HomeworkSubmission, HomeworkSubmissionSchema } from '../../schemas/homework-submission.schema';
import { Attempt, AttemptSchema } from '../../schemas/attempt.schema';
import { Test, TestSchema } from '../../schemas/test.schema';
import { TestSnapshot, TestSnapshotSchema } from '../../schemas/test-snapshot.schema';
import { TestAttempt, TestAttemptSchema } from '../../schemas/test-attempt.schema';
import { User, UserSchema } from '../../schemas/user.schema';
import { IntegrationModule } from '../integration/integration.module';
import { HomeworkService } from './homework.service';
import { HomeworkController } from './homework.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Homework.name, schema: HomeworkSchema },
      { name: HomeworkSubmission.name, schema: HomeworkSubmissionSchema },
      // Прикреплённый тест — ссылка на тест платформы, а результат лежит в
      // общих attempts: и то и другое читается здесь, чтобы преподаватель
      // видел итог рядом с заданием, а не в другом разделе.
      { name: Attempt.name, schema: AttemptSchema },
      { name: Test.name, schema: TestSchema },
      // Второй, независимый источник прикреплённого теста — свой вариант из
      // тренажёра (см. bank-модуль): у него свой формат вопросов и своя
      // коллекция попыток, ссылка по строковому testId, а не ObjectId.
      { name: TestSnapshot.name, schema: TestSnapshotSchema },
      { name: TestAttempt.name, schema: TestAttemptSchema },
      { name: User.name, schema: UserSchema },
    ]),
    IntegrationModule,
  ],
  controllers: [HomeworkController],
  providers: [HomeworkService],
  exports: [HomeworkService],
})
export class HomeworkModule {}
