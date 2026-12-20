import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type TopicDocument = Topic & Document;

/**
 * Тема курса. Допускается ровно один уровень вложенности: у темы могут быть
 * подтемы, у подтемы — уже нет. Глубина ограничена намеренно: произвольная
 * вложенность в учебных материалах быстро превращается в свалку, где ученик
 * не понимает, где находится, а учитель — куда класть урок.
 *
 * Уроки крепятся к любой теме: и к родительской, и к подтеме.
 *
 * dependencies — рёбра графа предпосылок (DAG): это про порядок изучения,
 * а не про вложенность. Две разные структуры, не путать.
 */
@Schema({ timestamps: false })
export class Topic {
  @Prop({ type: Types.ObjectId, ref: 'Course', required: true, index: true })
  courseId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Topic', default: null, index: true })
  parentId: Types.ObjectId | null;

  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: Number, required: true, default: 0 })
  orderIndex: number;

  @Prop({ type: [Types.ObjectId], ref: 'Topic', default: [] })
  dependencies: Types.ObjectId[];

  /**
   * Счётчики позиций для того, что создаётся внутри темы: уроков и подтем.
   *
   * Позиция выдаётся атомарным $inc по счётчику, а не чтением максимума с
   * последующей записью: при параллельном создании чтение максимума выдаёт всем
   * запросам одно и то же число, записи садятся на одну позицию, и порядок в
   * дереве становится произвольным.
   *
   * Поля заводятся лениво: у тем, созданных до этой правки, их нет, и первое
   * обращение догоняет счётчик до фактического конца списка.
   */
  @Prop({ type: Number })
  lessonSeq?: number;

  @Prop({ type: Number })
  subtopicSeq?: number;
}

export const TopicSchema = SchemaFactory.createForClass(Topic);

TopicSchema.index({ courseId: 1, parentId: 1, orderIndex: 1 });
