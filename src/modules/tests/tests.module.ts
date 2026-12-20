import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Test, TestSchema } from '../../schemas/test.schema';
import { Course, CourseSchema } from '../../schemas/course.schema';
import { Topic, TopicSchema } from '../../schemas/topic.schema';
import { Lesson, LessonSchema } from '../../schemas/lesson.schema';
import { TestsService } from './tests.service';
import { TestsController } from './tests.controller';
import { AttemptsModule } from '../attempts/attempts.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Test.name, schema: TestSchema },
      { name: Course.name, schema: CourseSchema },
      { name: Topic.name, schema: TopicSchema },
      { name: Lesson.name, schema: LessonSchema },
    ]),
    AttemptsModule,
  ],
  controllers: [TestsController],
  providers: [TestsService],
  exports: [TestsService],
})
export class TestsModule {}
