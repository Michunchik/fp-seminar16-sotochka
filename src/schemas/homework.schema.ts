import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type HomeworkDocument = Homework & Document;

/**
 * Домашнее задание.
 *
 * Урок необязателен. Изначально задание жило только внутри урока курса, но
 * занятия идут в Telegram, а курсы наполнены не по всем предметам: требовать
 * урок значило запрещать выдавать домашнее там, где курса ещё нет. Теперь
 * это два независимых случая — материал в курсе и задание от преподавателя,
 * и второй ничего не ждёт от первого.
 *
 * `studentIds` — кому выдано. Пустой список означал бы «всем», а «все» на
 * платформе с двумя сотнями учеников — это не то, что кто-то имеет в виду,
 * поэтому адресаты всегда перечислены явно.
 *
 * `testId` — прикреплённый тест платформы. Хранится ссылкой, а не копией:
 * ученик проходит тот же самый тест обычным экраном, и результат ложится в
 * ту же коллекцию attempts, откуда его читает журнал. Иначе пришлось бы
 * заводить второй вид попыток и вторую логику проверки.
 */
@Schema({ timestamps: { createdAt: true, updatedAt: true } })
export class Homework {
  @Prop({ type: Types.ObjectId, ref: 'Lesson', default: null, index: true })
  lessonId: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  teacherId: Types.ObjectId;

  @Prop({ type: [Types.ObjectId], ref: 'User', default: [], index: true })
  studentIds: Types.ObjectId[];

  @Prop({ type: Types.ObjectId, ref: 'Test', default: null })
  testId: Types.ObjectId | null;

  /**
   * Второй, независимый способ прикрепить тест — свой вариант из тренажёра
   * (коллекция test_snapshots, см. TestSnapshot). Строковый testId вида
   * "t_xxx", не ObjectId: у снапшота своя, не-Mongo адресация (та же, что
   * в ссылке /play?id=…), и своя коллекция попыток (test_attempts) —
   * ref на Test здесь не подходит, форматы вопросов тоже разные.
   */
  @Prop({ type: String, default: null })
  snapshotId: string | null;

  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: String, default: '' })
  description: string;

  @Prop({ type: Date, default: null })
  dueDate: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export const HomeworkSchema = SchemaFactory.createForClass(Homework);
