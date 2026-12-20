import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type TestAttemptDocument = TestAttempt & Document;

/**
 * Запись о прохождении теста из Web-Packer Pro.
 * Хранит набранные баллы, затраченное время, детальные ответы и связь со студентом и уроком.
 */
@Schema({ timestamps: true, collection: 'test_attempts' })
export class TestAttempt {
  @Prop({ required: true, index: true })
  testId: string; // e.g. t_9a8f2c

  @Prop({ type: String, default: null, index: true })
  userId?: string;

  @Prop({ type: String, default: null, index: true })
  courseId?: string;

  @Prop({ type: String, default: null, index: true })
  lessonId?: string;

  @Prop({ type: Number, required: true, default: 0 })
  score: number;

  @Prop({ type: Number, required: true, default: 0 })
  maxScore: number;

  @Prop({ type: Number, required: true, default: 0 })
  percentage: number;

  /**
   * Сколько заданий в попытке ждут проверки преподавателем (развёрнутый ответ)
   * и сколько они стоят. В score/maxScore/percentage они не входят: при
   * maxScore = 0 автоматического результата нет, показываем «на проверке».
   */
  @Prop({ type: Number, default: 0 })
  manualCount: number;

  @Prop({ type: Number, default: 0 })
  manualMaxScore: number;

  @Prop({ type: Number, required: true, default: 0 })
  spentTimeSeconds: number;

  @Prop({ type: Array, default: [] })
  failures?: any[];

  @Prop({ type: String, default: null })
  hash?: string;

  @Prop({ type: Object, default: {} })
  userAnswers?: any;

  @Prop({ type: Object, default: {} })
  detailedAnswers?: any;

  /**
   * Что именно ответил ученик — по заданию. Поля не было вовсе, а
   * saveTestAttempt его записывал: Mongoose при strict-схеме молча выбрасывал
   * ответы, и разбор попытки было не из чего построить — оставался только
   * итоговый процент.
   */
  @Prop({ type: Array, default: [] })
  answers: { taskId?: string; task_id?: string; answer?: unknown; spentTimeSeconds?: number }[];

  @Prop({ type: String, default: null })
  studentName: string | null;

  @Prop({ type: Date, default: null })
  completedAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export const TestAttemptSchema = SchemaFactory.createForClass(TestAttempt);

TestAttemptSchema.index({ userId: 1, createdAt: -1 });
TestAttemptSchema.index({ testId: 1, createdAt: -1 });
TestAttemptSchema.index({ lessonId: 1, userId: 1 });
