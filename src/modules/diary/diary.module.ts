import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Attempt, AttemptSchema } from '../../schemas/attempt.schema';
import { Homework, HomeworkSchema } from '../../schemas/homework.schema';
import { HomeworkSubmission, HomeworkSubmissionSchema } from '../../schemas/homework-submission.schema';
import { TestAttempt, TestAttemptSchema } from '../../schemas/test-attempt.schema';
import { TestSnapshot, TestSnapshotSchema } from '../../schemas/test-snapshot.schema';
import { User, UserSchema } from '../../schemas/user.schema';
import { IntegrationModule } from '../integration/integration.module';
import { DiaryController } from './diary.controller';
import { DiaryService } from './diary.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Attempt.name, schema: AttemptSchema },
      { name: Homework.name, schema: HomeworkSchema },
      { name: HomeworkSubmission.name, schema: HomeworkSubmissionSchema },
      { name: TestAttempt.name, schema: TestAttemptSchema },
      { name: TestSnapshot.name, schema: TestSnapshotSchema },
      { name: User.name, schema: UserSchema },
    ]),
    IntegrationModule,
  ],
  controllers: [DiaryController],
  providers: [DiaryService],
})
export class DiaryModule {}
