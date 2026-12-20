import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type BoardDocument = Board & Document;

/**
 * Интерактивная доска занятия: учитель и ученики рисуют на ней вместе.
 *
 * Содержимое доски (штрихи, фигуры, ссылки на картинки) лежит в поле `ydoc` —
 * это состояние Yjs, его пишет и читает только сервис board-sync. API это
 * поле не выбирает (select: false): ему достаточно метаданных и прав, а сама
 * доска может весить мегабайты.
 *
 * Ссылки объявлены через MongooseSchema.Types.ObjectId, а не Types из mongoose:
 * второй вариант резолвится в Mixed и сохраняет строки как есть (см. ref-match.ts).
 */
@Schema({ timestamps: true, collection: 'boards' })
export class Board {
  @Prop({ type: String, required: true, trim: true, maxlength: 200 })
  title: string;

  /** Кто создал доску и управляет ею: учитель (или администратор). */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true })
  ownerId: Types.ObjectId;

  /** Ученики, которые видят доску. */
  @Prop({ type: [MongooseSchema.Types.ObjectId], ref: 'User', default: [], index: true })
  studentIds: Types.ObjectId[];

  /** Могут ли ученики рисовать. Учитель переключает это прямо на уроке. */
  @Prop({ type: Boolean, default: true })
  studentsCanEdit: boolean;

  /** Дата занятия YYYY-MM-DD — для сортировки и подписи в списке. */
  @Prop({ type: String, default: null })
  lessonDate: string | null;

  /** Состояние Yjs. Пишет только board-sync. */
  @Prop({ type: Buffer, default: null, select: false })
  ydoc: Buffer | null;

  @Prop({ type: Number, default: 0 })
  sizeBytes: number;

  /** Когда на доске последний раз что-то меняли (ставит board-sync). */
  @Prop({ type: Date, default: null })
  contentUpdatedAt: Date | null;

  /** Доска в архиве: из списков пропадает, открыть можно только на чтение. */
  @Prop({ type: Date, default: null })
  archivedAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export const BoardSchema = SchemaFactory.createForClass(Board);
BoardSchema.index({ ownerId: 1, updatedAt: -1 });
BoardSchema.index({ studentIds: 1, updatedAt: -1 });
