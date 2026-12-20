import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type BankTopicDocument = BankTopic & Document;

/**
 * Тема банка заданий (ФИПИ). Коллекция bank_topics, а не topics: последняя
 * уже занята темами курсов платформы (schemas/topic.schema.ts).
 *
 * _id — естественный код темы («1.1»), поэтому строка, а не ObjectId:
 * импорт идемпотентен по нему без вспомогательных уникальных индексов.
 * Документы пишет tools/import_bank.py, платформа их только читает.
 */
@Schema({ collection: 'bank_topics', versionKey: false, timestamps: false })
export class BankTopic {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ type: String, required: true })
  title: string;

  @Prop({ type: Number, required: true })
  section: number;

  @Prop({ type: Number, required: true })
  number: number;

  // section * 1000 + number: иначе «2.10» при сортировке встаёт между «2.1» и «2.2»
  @Prop({ type: Number, required: true })
  order: number;

  @Prop({ type: String, required: true })
  subject: string;

  @Prop({ type: String, default: 'ЕГЭ', index: true })
  exam_type?: string;

  @Prop({ type: String, default: '' })
  code?: string;

  @Prop({ type: String, required: true })
  source: string;
}

export const BankTopicSchema = SchemaFactory.createForClass(BankTopic);
