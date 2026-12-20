import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { Subject } from './subject.enum';

export enum QuestionType {
  SINGLE = 'SINGLE',
  MULTIPLE = 'MULTIPLE',
  MATCHING = 'MATCHING',
  NUMERIC = 'NUMERIC',
  ESSAY = 'ESSAY',
}

export enum TestType {
  PRACTICE = 'PRACTICE',
  EXAM = 'EXAM',
}

// _id НЕ отключаем (в отличие от NumericAnswer ниже): grading-логика в
// AttemptsService и фронтенд-форма теста ссылаются на option._id как на
// идентификатор варианта ответа (SINGLE/MULTIPLE/MATCHING).
@Schema()
export class QuestionOption {
  _id: Types.ObjectId;

  @Prop({ type: String, required: true })
  text: string;

  // используется для SINGLE / MULTIPLE
  @Prop({ type: Boolean, default: false })
  isCorrect: boolean;

  // используется для MATCHING — ключ правой колонки, с которым сопоставляется текст
  @Prop({ type: String, default: null })
  matchKey: string | null;
}
export const QuestionOptionSchema = SchemaFactory.createForClass(QuestionOption);

@Schema({ _id: false })
export class NumericAnswer {
  @Prop({ type: Number, required: true })
  correctValue: number;

  @Prop({ type: Number, default: 0 })
  tolerance: number;
}
export const NumericAnswerSchema = SchemaFactory.createForClass(NumericAnswer);

@Schema({ timestamps: { createdAt: true, updatedAt: false } })
export class Question {
  _id: Types.ObjectId;

  @Prop({ type: String, enum: QuestionType, required: true })
  type: QuestionType;

  @Prop({ type: String, required: true })
  text: string;

  @Prop({ type: Number, required: true, default: 0 })
  orderIndex: number;

  @Prop({ type: Number, required: true, default: 1 })
  points: number;

  @Prop({ type: [QuestionOptionSchema], default: [] })
  options: QuestionOption[];

  @Prop({ type: NumericAnswerSchema, default: null })
  numericAnswer: NumericAnswer | null;

  createdAt: Date;
}
export const QuestionSchema = SchemaFactory.createForClass(Question);

export type TestDocument = Test & Document;

/**
 * Вопросы хранятся вложенно в Test, а не отдельной коллекцией:
 * тест всегда читается/редактируется целиком (нет паттерна "дай мне один
 * вопрос без контекста теста"), а размер (обычно < 100 вопросов) далеко
 * от лимита документа. Это же решение упрощает атомарное редактирование
 * структуры теста в конструкторе на фронте.
 */
@Schema({ timestamps: { createdAt: true, updatedAt: true } })
export class Test {
  @Prop({ type: Types.ObjectId, ref: 'Lesson', default: null, index: true })
  lessonId: Types.ObjectId | null;

  /**
   * Предмет — записывается на TestsService.create (из dto.subject, либо из
   * курса урока, если lessonId дан). Не считается на чтении через цепочку
   * урок→тема→курс: у части тестов lessonId уже осиротел (урок пересобрали
   * или удалили), и такой join на существующих данных молча возвращал
   * пусто — учитель не находил в выдаче ДЗ ни одного своего теста.
   */
  @Prop({ type: String, enum: Subject, default: null, index: true })
  subject: Subject | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  createdBy: Types.ObjectId | null;

  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: Number, default: null })
  timeLimitMinutes: number | null;

  @Prop({ type: Number, default: 1 })
  maxAttempts: number;

  @Prop({ type: String, enum: TestType, required: true, default: TestType.PRACTICE })
  type: TestType;

  @Prop({ type: [QuestionSchema], default: [] })
  questions: Question[];

  /**
   * Сумма баллов за все вопросы — считается на записи (TestsService), а не
   * геттером на чтении: нужна и в списках, где questions не подтягивают
   * целиком (баллы ученика показываются в процентах — «3 из 6» ничего не
   * говорит, если рядом нет максимума).
   */
  @Prop({ type: Number, default: 0 })
  maxScore: number;

  createdAt: Date;
  updatedAt: Date;
}

export const TestSchema = SchemaFactory.createForClass(Test);

// lessonId уже проиндексирован через @Prop({ index: true }) выше —
// отдельный TestSchema.index({ lessonId: 1 }) был бы дублем.
