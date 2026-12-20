import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Course, CourseSchema } from '../../schemas/course.schema';
import { Topic, TopicSchema } from '../../schemas/topic.schema';
import { Lesson, LessonSchema } from '../../schemas/lesson.schema';
import { ContentAccessService } from './content-access.service';

@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Course.name, schema: CourseSchema },
      { name: Topic.name, schema: TopicSchema },
      { name: Lesson.name, schema: LessonSchema },
    ]),
  ],
  providers: [ContentAccessService],
  exports: [ContentAccessService],
})
export class ContentModule {}
