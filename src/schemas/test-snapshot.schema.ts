import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type TestSnapshotDocument = TestSnapshot & Document;

export class TestSnapshotSettings {
  @Prop({ type: Number, default: 30 })
  timeLimitMinutes?: number;

  @Prop({ type: Boolean, default: true })
  shuffle?: boolean;

  @Prop({ type: Boolean, default: false })
  showAnswersImmediately?: boolean;
}

/**
 * Неизменяемый снапшот сгенерированного теста / варианта для плеера.
 * Хранит канонический массив заданий на момент генерации, чтобы изменения в банке
 * не ломали уже созданные ссылки и проверки.
 */
@Schema({ timestamps: true, collection: 'test_snapshots' })
export class TestSnapshot {
  @Prop({ required: true, unique: true, index: true })
  testId: string; // e.g. t_9a8f2c

  @Prop({ required: true })
  title: string;

  @Prop({ type: String, default: null })
  subject?: string;

  @Prop({ type: String, default: null, index: true })
  courseId?: string;

  @Prop({ type: String, default: null, index: true })
  lessonId?: string;

  @Prop({ type: String, default: null, index: true })
  createdBy?: string;

  @Prop({ type: Boolean, default: false })
  isPinned: boolean;

  @Prop({ type: Object, default: {} })
  settings: {
    timeLimitMinutes?: number;
    shuffle?: boolean;
    showAnswersImmediately?: boolean;
  };

  @Prop({ type: Array, required: true })
  tasks: any[];

  createdAt?: Date;
  updatedAt?: Date;
}

export const TestSnapshotSchema = SchemaFactory.createForClass(TestSnapshot);

TestSnapshotSchema.index({ createdBy: 1, isPinned: -1, createdAt: -1 });
// lessonId и courseId уже проиндексированы через @Prop({ index: true }) выше
