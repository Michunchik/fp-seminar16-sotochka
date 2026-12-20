import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { ExamType } from './user.schema';

export type GroupDocument = Group & Document;

/**
 * students хранится как встроенный массив ObjectId, а не отдельная коллекция
 * GroupMember. Обоснование:
 *  - Размер группы — десятки учеников максимум, документ никогда не приблизится
 *    к лимиту MongoDB в 16 МБ.
 *  - Основной паттерн чтения — "дать состав группы целиком" (список учеников
 *    в журнале, в расписании, при рассылке ДЗ) — это одно чтение без join'а.
 *  - Ученики меняют группу редко, так что дублирование id при обновлении
 *    (добавить/убрать из массива) — дешевле, чем плата за $lookup на каждый
 *    рендер журнала оценок.
 *  - Если понадобится обратный запрос "во всех группах какого ученика" —
 *    он редкий (админ-функция), и его можно обслужить индексом по students.
 */
@Schema({ timestamps: { createdAt: true, updatedAt: true } })
export class Group {
  @Prop({ type: String, required: true, trim: true })
  name: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  teacherId: Types.ObjectId;

  @Prop({ type: String, enum: ExamType, required: true })
  examType: ExamType;

  @Prop({ type: Number, required: true })
  cohortYear: number;

  @Prop({ type: [Types.ObjectId], ref: 'User', default: [] })
  students: Types.ObjectId[];

  createdAt: Date;
  updatedAt: Date;
}

export const GroupSchema = SchemaFactory.createForClass(Group);

// teacherId уже проиндексирован через @Prop({ index: true }) выше.
GroupSchema.index({ students: 1 });
