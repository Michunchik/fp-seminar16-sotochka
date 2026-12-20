import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../../schemas/user.schema';
import { Course, CourseSchema } from '../../schemas/course.schema';
import { TestAttempt, TestAttemptSchema } from '../../schemas/test-attempt.schema';
import { TopicProgress, TopicProgressSchema } from '../../schemas/topic-progress.schema';
import { Topic, TopicSchema } from '../../schemas/topic.schema';
import { Lesson, LessonSchema } from '../../schemas/lesson.schema';
import { DemoLifecycleService } from './demo-lifecycle.service';
import { TelegramLink, TelegramLinkSchema } from '../../schemas/telegram-link.schema';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { IntegrationModule } from '../integration/integration.module';
import { LeadsModule } from '../leads/leads.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Course.name, schema: CourseSchema },
      { name: TelegramLink.name, schema: TelegramLinkSchema },
      { name: TestAttempt.name, schema: TestAttemptSchema },
      { name: TopicProgress.name, schema: TopicProgressSchema },
      { name: Topic.name, schema: TopicSchema },
      { name: Lesson.name, schema: LessonSchema },
    ]),
    IntegrationModule,
    LeadsModule,
  ],
  controllers: [UsersController],
  providers: [UsersService, DemoLifecycleService],
  exports: [UsersService],
})
export class UsersModule {}

