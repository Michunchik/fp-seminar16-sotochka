import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Course, CourseSchema } from '../../schemas/course.schema';
import { Lesson, LessonSchema } from '../../schemas/lesson.schema';
import { Topic, TopicSchema } from '../../schemas/topic.schema';
import { TopicsService } from './topics.service';
import { TopicsController } from './topics.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Topic.name, schema: TopicSchema },
      { name: Lesson.name, schema: LessonSchema },
      // курс нужен ради счётчика позиций тем верхнего уровня (Course.topicSeq)
      { name: Course.name, schema: CourseSchema },
    ]),
  ],
  controllers: [TopicsController],
  providers: [TopicsService],
  exports: [TopicsService],
})
export class TopicsModule {}
