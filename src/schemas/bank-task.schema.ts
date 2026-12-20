import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type BankTaskDocument = BankTask & Document;

export enum BankAnswerType {
  SHORT = 'Краткий ответ',
  LONG = 'Развернутый ответ',
}

/**
 * Задание банка. Отдельная коллекция, а не массив внутри темы: задания
 * выбираются по теме случайной выборкой с пагинацией — вложенность упёрлась бы
 * в лимит документа 16 МБ и лишила фильтрации.
 */
@Schema({ collection: 'bank_tasks', versionKey: false, timestamps: false, autoIndex: false })
export class BankTask {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true, index: true })
  guid: string;

  @Prop({ type: Number, default: 0 })
  order?: number;

  @Prop({ type: [String], default: [] })
  topic_ids: string[];

  @Prop({ type: String, default: '' })
  condition: string;

  @Prop({ type: String, required: true })
  answer_type: string;

  @Prop({ type: String, default: '' })
  answer: string;

  @Prop({ type: Array, default: [] })
  answers?: any[];

  @Prop({ type: [String], default: [] })
  answer_files?: string[];

  @Prop({ type: String, default: null })
  solution: string | null;

  @Prop({ type: Boolean, default: false })
  answer_verified: boolean;

  @Prop({ type: Boolean, default: false })
  is_detailed_answer?: boolean;

  @Prop({ type: Boolean, default: false })
  verified_answer?: boolean;

  @Prop({ type: [String], default: [] })
  condition_images: string[];

  @Prop({ type: [String], default: [] })
  solution_images: string[];

  @Prop({ type: String, required: true })
  subject: string;

  @Prop({ type: String, required: true })
  source: string;

  @Prop({ type: String, default: null, index: true })
  source_id?: string | null;

  @Prop({ type: [String], default: [] })
  sources?: string[];

  @Prop({ type: Array, default: [] })
  external_ids?: Array<{ source: string; id: string; guid: string }>;

  @Prop({ type: String, default: null, index: true })
  content_hash?: string | null;

  @Prop({ type: [Number], default: [] })
  shingle_hashes?: number[];

  @Prop({ type: [String], default: [] })
  notDuplicateIds?: string[];

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  @Prop({ type: String, default: null })
  deletedBy?: string | null;

  @Prop({ type: Date, default: null })
  createdAt?: Date;

  @Prop({ type: Date, default: null })
  updatedAt?: Date;

  @Prop({ type: String, default: null })
  updatedBy?: string | null;

  // Дополнительные поля для конструктора тестов
  @Prop({ type: String, default: 'ЕГЭ', index: true })
  exam_type?: string; // 'ЕГЭ', 'ОГЭ', 'Другое'

  @Prop({ type: String, default: null, index: true })
  exam_task_type?: string | null; // Номер задания в ЕГЭ / ОГЭ (например "1", "2" ... "19")

  @Prop({ type: String, default: null, index: true })
  theme?: string | null; // Название темы / кодификатор

  @Prop({ type: String, default: null })
  level?: string | null; // 'A' (Базовый), 'B' (Повышенный), 'C' (Высокий) (только если задан в ID)

  @Prop({ type: Number, default: 1 })
  points?: number; // Первичный балл

  @Prop({ type: Array, default: [] })
  options?: any[]; // Варианты ответов для тестов с выбором
}

export const BankTaskSchema = SchemaFactory.createForClass(BankTask);
