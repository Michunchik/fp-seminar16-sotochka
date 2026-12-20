import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { Subject } from './subject.enum';

export type CourseDocument = Course & Document;

@Schema({ timestamps: { createdAt: true, updatedAt: true } })
export class Course {
  @Prop({ type: String, required: true, trim: true })
  title: string;

  // предмет из закрытого справочника: по нему выдаются права учителю
  @Prop({ type: String, enum: Subject, required: true, index: true })
  subject: Subject;

  @Prop({ type: String, default: '' })
  description: string;

  /**
   * Черновик не виден ученикам. Наполнение курса — процесс на недели, и без
   * этого флага незаконченный материал сразу утекал бы в кабинет ученика.
   */
  @Prop({ type: Boolean, default: false, index: true })
  isPublished: boolean;

  /**
   * Счётчик позиций тем верхнего уровня — см. Topic.lessonSeq: позиция выдаётся
   * атомарным $inc, иначе параллельно созданные темы делят один номер.
   * Заводится лениво, у курсов до этой правки поля нет.
   */
  @Prop({ type: Number })
  topicSeq?: number;

  createdAt: Date;
  updatedAt: Date;
}

export const CourseSchema = SchemaFactory.createForClass(Course);
