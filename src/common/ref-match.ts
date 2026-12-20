import { Types } from 'mongoose';

/**
 * Условие поиска по ссылочному полю, которое в базе лежит то строкой, то ObjectId.
 *
 * Причина разнобоя: `@Prop({ type: Types.ObjectId })` — где Types берётся из
 * mongoose — в связке @nestjs/mongoose 10 + mongoose 8 резолвится не в ObjectId,
 * а в Mixed (проверяется через `LessonSchema.path('topicId').instance`). Mongoose
 * такое поле не приводит и сохраняет ровно то, что пришло: API кладёт строку из
 * JSON, сид — настоящий ObjectId. В одной коллекции сосуществуют обе формы.
 *
 * Из-за этого `find({ topicId: { $in: [<ObjectId из _id>] } })` не находил
 * ничего: уроки создавались с 201, но список уроков курса приходил пустым и
 * в дереве структуры они не появлялись.
 *
 * Это заплатка на время. Настоящее решение — объявить пути через
 * `MongooseSchema.Types.ObjectId` и разово привести данные миграцией; после
 * этого Mongoose снова начнёт приводить строки из запросов сам, и функция
 * станет не нужна.
 */
export function refMatch(value: unknown | unknown[]) {
  const values = Array.isArray(value) ? value : [value];
  const forms: (string | Types.ObjectId)[] = [];

  for (const item of values) {
    if (item === null || item === undefined) continue;
    const asString = String(item);
    forms.push(asString);
    if (Types.ObjectId.isValid(asString)) forms.push(new Types.ObjectId(asString));
  }

  return { $in: forms };
}
