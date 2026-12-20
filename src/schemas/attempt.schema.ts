import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum AttemptStatus {
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
}

// response — mixed: string | number | string[] | Record<matchKey, string>
// в зависимости от QuestionType соответствующего вопроса
@Schema({ _id: false })
export class AttemptAnswer {
  @Prop({ type: Types.ObjectId, required: true })
  questionId: Types.ObjectId;

  @Prop({ type: Object, default: null })
  response: unknown;

  @Prop({ type: Boolean, default: null })
  isCorrect: boolean | null;

  @Prop({ type: Number, default: null })
  pointsAwarded: number | null;

  // используется учителем при ручной проверке ESSAY
  @Prop({ type: String, default: null })
  teacherComment: string | null;
}
export const AttemptAnswerSchema = SchemaFactory.createForClass(AttemptAnswer);

export type AttemptDocument = Attempt & Document;

@Schema({ timestamps: false })
export class Attempt {
  @Prop({ type: Types.ObjectId, ref: 'Test', required: true, index: true })
  testId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  studentId: Types.ObjectId;

  @Prop({ type: Date, required: true, default: () => new Date() })
  startedAt: Date;

  @Prop({ type: Date, default: null, index: true })
  submittedAt: Date | null;

  @Prop({ type: Number, default: null })
  score: number | null;

  @Prop({ type: String, enum: AttemptStatus, required: true, default: AttemptStatus.IN_PROGRESS })
  status: AttemptStatus;

  @Prop({ type: [AttemptAnswerSchema], default: [] })
  answers: AttemptAnswer[];
}

export const AttemptSchema = SchemaFactory.createForClass(Attempt);

// Журнал оценок: "все попытки ученика", "все попытки по тесту",
// "попытки за период" — три главных паттерна чтения журнала.
AttemptSchema.index({ studentId: 1, submittedAt: -1 });
AttemptSchema.index({ testId: 1, studentId: 1 });
