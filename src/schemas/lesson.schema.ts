import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum BlockType {
  TEXT = 'text',
  HEADING = 'heading',
  VIDEO = 'video',
  PDF = 'pdf',
  IMAGE = 'image',
  FILE = 'file',
  EMBED = 'embed',
  CALLOUT = 'callout',
  TEST = 'test',
}

/**
 * Блок контента урока. Урок собирается из произвольной последовательности
 * блоков — это и есть «наполнять чем угодно»: раньше урок держал ровно три
 * поля (видео, PDF, html), и вставить два видео подряд или картинку между
 * абзацами было невозможно.
 *
 * Одна плоская форма на все типы вместо дискриминированного union: Mongoose
 * не умеет полиморфные поддокументы без отдельных дискриминаторов, а набор
 * полей здесь короткий. Какие поля значимы — определяет type.
 */
@Schema({ _id: true })
export class ContentBlock {
  _id: Types.ObjectId;

  @Prop({ type: String, enum: BlockType, required: true })
  type: BlockType;

  @Prop({ type: Number, required: true, default: 0 })
  order: number;

  // TEXT / HEADING / CALLOUT — содержимое; для остальных типов подпись
  @Prop({ type: String, default: '' })
  content: string;

  // VIDEO / PDF / IMAGE / FILE / EMBED — адрес ресурса
  @Prop({ type: String, default: null })
  url: string | null;

  // человекочитаемое имя файла, размер в байтах — для типа FILE
  @Prop({ type: String, default: null })
  fileName: string | null;

  @Prop({ type: Number, default: null })
  fileSize: number | null;

  /**
   * Превью для VIDEO, когда сам ролик не у нас, а по внешней ссылке
   * (например, запись вебинара на Яндекс.Диске). Плеер встраивать некуда —
   * блок рендерится кликабельной карточкой с этой картинкой вместо тега
   * <video>, ссылка открывается в новой вкладке.
   */
  @Prop({ type: String, default: null })
  thumbnailUrl: string | null;
}
export const ContentBlockSchema = SchemaFactory.createForClass(ContentBlock);

export type LessonDocument = Lesson & Document;

@Schema({ timestamps: { createdAt: true, updatedAt: true } })
export class Lesson {
  @Prop({ type: Types.ObjectId, ref: 'Topic', required: true, index: true })
  topicId: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: Number, required: true, default: 0 })
  orderIndex: number;

  @Prop({ type: String, default: '' })
  summary: string;

  @Prop({ type: [ContentBlockSchema], default: [] })
  blocks: ContentBlock[];

  @Prop({ type: Boolean, default: false })
  isPublished: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export const LessonSchema = SchemaFactory.createForClass(Lesson);

LessonSchema.index({ topicId: 1, orderIndex: 1 });
