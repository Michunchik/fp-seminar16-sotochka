import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Lesson, LessonSchema } from '../../schemas/lesson.schema';
import { Topic, TopicSchema } from '../../schemas/topic.schema';
import { LessonsService } from './lessons.service';
import { LessonsController } from './lessons.controller';

@Module({
  imports: [MongooseModule.forFeature([
      { name: Lesson.name, schema: LessonSchema },
      { name: Topic.name, schema: TopicSchema },
    ])],
  controllers: [LessonsController],
  providers: [LessonsService],
  exports: [LessonsService],
})
export class LessonsModule {}
