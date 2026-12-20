import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from './user.schema';
import { Group, GroupSchema } from './group.schema';
import { Course, CourseSchema } from './course.schema';
import { Topic, TopicSchema } from './topic.schema';
import { Lesson, LessonSchema } from './lesson.schema';
import { Test, TestSchema } from './test.schema';
import { Attempt, AttemptSchema } from './attempt.schema';
import { Homework, HomeworkSchema } from './homework.schema';
import { HomeworkSubmission, HomeworkSubmissionSchema } from './homework-submission.schema';
import { ScheduleEvent, ScheduleEventSchema } from './schedule-event.schema';
import { TopicProgress, TopicProgressSchema } from './topic-progress.schema';
import { TelegramLink, TelegramLinkSchema } from './telegram-link.schema';
import { TelegramLesson, TelegramLessonSchema } from './telegram-lesson.schema';
import { TgUser, TgUserSchema } from './tg-user.schema';
import {
  TgSchedule,
  TgScheduleSchema,
  TgScheduleTemplate,
  TgScheduleTemplateSchema,
} from './tg-schedule.schema';
import { SupportTicket, SupportTicketSchema } from './support-ticket.schema';

export * from './subject.enum';
export * from './user.schema';
export * from './group.schema';
export * from './course.schema';
export * from './topic.schema';
export * from './lesson.schema';
export * from './test.schema';
export * from './attempt.schema';
export * from './homework.schema';
export * from './homework-submission.schema';
export * from './schedule-event.schema';
export * from './topic-progress.schema';
export * from './telegram-link.schema';
export * from './telegram-lesson.schema';
export * from './tg-user.schema';
export * from './tg-schedule.schema';
export * from './bank-task.schema';
export * from './bank-topic.schema';
export * from './bank-audit-log.schema';
export * from './test-snapshot.schema';
export * from './test-attempt.schema';
export * from './support-ticket.schema';

// Единая точка регистрации всех моделей — импортируется в модулях,
// которым нужен доступ к нескольким коллекциям сразу (например, seed).
export const AllMongooseFeatures = MongooseModule.forFeature([
  { name: User.name, schema: UserSchema },
  { name: Group.name, schema: GroupSchema },
  { name: Course.name, schema: CourseSchema },
  { name: Topic.name, schema: TopicSchema },
  { name: Lesson.name, schema: LessonSchema },
  { name: Test.name, schema: TestSchema },
  { name: Attempt.name, schema: AttemptSchema },
  { name: Homework.name, schema: HomeworkSchema },
  { name: HomeworkSubmission.name, schema: HomeworkSubmissionSchema },
  { name: ScheduleEvent.name, schema: ScheduleEventSchema },
  { name: TopicProgress.name, schema: TopicProgressSchema },
  { name: TelegramLink.name, schema: TelegramLinkSchema },
  { name: TelegramLesson.name, schema: TelegramLessonSchema },
  { name: TgUser.name, schema: TgUserSchema },
  { name: TgSchedule.name, schema: TgScheduleSchema },
  { name: TgScheduleTemplate.name, schema: TgScheduleTemplateSchema },
  { name: SupportTicket.name, schema: SupportTicketSchema },
]);
