import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type TelegramLessonDocument = TelegramLesson & Document;

/**
 * Занятие, приехавшее из Telegram. Отдельная коллекция, а не ScheduleEvent:
 * тот описывает занятие группы отрезком времени (startAt/endAt) и ничего не
 * знает ни о предмете, ни о домашнем задании, ни об отдельном ученике.
 * Свести две модели в одну значило бы испортить обе.
 *
 * Данные здесь — копия. Единственный хозяин расписания — мини-приложение,
 * платформа только показывает. Поэтому записи пересоздаются синхронизацией
 * и редактировать их через API нельзя.
 *
 * Хранится всё расписание целиком, включая занятия учеников, которых ещё
 * не сопоставили с аккаунтами платформы: администратору нужна полная
 * неделя преподавателя, а не та её часть, что успели привязать.
 */
@Schema({ timestamps: false, collection: 'telegramlessons' })
export class TelegramLesson {
  // _id занятия в базе мини-приложения. Ключ идемпотентности: повторная
  // синхронизация обновляет запись, а не плодит дубликаты.
  @Prop({ type: String, required: true, unique: true })
  externalId: string;

  // Ученик на платформе. Пусто, пока его не привязали, — тогда занятие
  // видно администратору, но в кабинет ученика не попадает: попадать не в чей.
  @Prop({ type: Types.ObjectId, ref: 'User', default: null, index: true })
  studentId: Types.ObjectId | null;

  // Кто это в мини-приложении — есть всегда, в отличие от привязки.
  // По нему администратор смотрит расписание конкретного человека.
  @Prop({ type: String, required: true, index: true })
  telegramStudentId: string;

  @Prop({ type: String, default: '' })
  studentName: string;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  teacherId: Types.ObjectId | null;

  @Prop({ type: String, required: true, index: true })
  telegramTeacherId: string;

  @Prop({ type: String, default: '' })
  teacherName: string;

  // Дата строкой, как в мини-приложении: на границе суток часовой пояс
  // сдвигает Date на день, и занятие уезжает во вчера.
  @Prop({ type: String, required: true })
  date: string;

  @Prop({ type: String, required: true })
  startTime: string;

  @Prop({ type: String, required: true })
  endTime: string;

  // Без enum намеренно: справочники предметов в двух системах совпадают,
  // но живут порознь. Расхождение должно приводить к странной подписи в
  // интерфейсе, а не к падению всей синхронизации на валидации.
  @Prop({ type: String, default: null })
  subject: string | null;

  @Prop({ type: String, default: '' })
  topic: string;

  @Prop({ type: String, default: '' })
  comment: string;

  @Prop({ type: String, default: '' })
  homeworkText: string;

  @Prop({ type: Date, default: null })
  homeworkUpdatedAt: Date | null;

  @Prop({ type: Date, required: true })
  syncedAt: Date;
}

export const TelegramLessonSchema = SchemaFactory.createForClass(TelegramLesson);

// Кабинет ученика спрашивает «мои занятия за период», экран администратора —
// «неделя этого человека». Оба запроса всегда с диапазоном дат.
TelegramLessonSchema.index({ studentId: 1, date: 1 });
TelegramLessonSchema.index({ telegramStudentId: 1, date: 1 });
TelegramLessonSchema.index({ telegramTeacherId: 1, date: 1 });
