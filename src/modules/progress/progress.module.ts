import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TopicProgress, TopicProgressSchema } from '../../schemas/topic-progress.schema';
import { Topic, TopicSchema } from '../../schemas/topic.schema';
import { Lesson, LessonSchema } from '../../schemas/lesson.schema';
import { TestAttempt, TestAttemptSchema } from '../../schemas/test-attempt.schema';
import { User, UserSchema } from '../../schemas/user.schema';
import { IntegrationModule } from '../integration/integration.module';
import { ProgressService } from './progress.service';
import { ProgressController } from './progress.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TopicProgress.name, schema: TopicProgressSchema },
      { name: Topic.name, schema: TopicSchema },
      { name: Lesson.name, schema: LessonSchema },
      { name: TestAttempt.name, schema: TestAttemptSchema },
      { name: User.name, schema: UserSchema },
    ]),
    IntegrationModule,
  ],
  controllers: [ProgressController],
  providers: [ProgressService],
})
export class ProgressModule {}
