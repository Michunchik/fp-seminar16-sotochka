import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { refMatch } from '../../common/ref-match';
import { Course, CourseDocument } from '../../schemas/course.schema';
import { Lesson, LessonDocument } from '../../schemas/lesson.schema';
import { Topic, TopicDocument } from '../../schemas/topic.schema';
import { UserDocument } from '../../schemas/user.schema';
import { ContentAccessService } from '../content/content-access.service';
import { CreateTopicDto, ReorderDto, UpdateTopicDto } from './dto/topic.dto';

@Injectable()
export class TopicsService {
  constructor(
    @InjectModel(Topic.name) private topicModel: Model<TopicDocument>,
    @InjectModel(Lesson.name) private lessonModel: Model<LessonDocument>,
    @InjectModel(Course.name) private courseModel: Model<CourseDocument>,
    private access: ContentAccessService,
  ) {}

  async create(user: UserDocument, dto: CreateTopicDto) {
    const course = await this.access.assertCourse(user, dto.courseId);

    let parent: TopicDocument | null = null;
    if (dto.parentId) {
      parent = await this.topicModel.findById(dto.parentId).exec();
      if (!parent) throw new NotFoundException('Родительская тема не найдена');
      // ровно один уровень вложенности: подтему внутрь подтемы не пускаем
      if (parent.parentId) {
        throw new BadRequestException('Подтему нельзя вложить в другую подтему');
      }
      if (parent.courseId.toString() !== dto.courseId) {
        throw new BadRequestException('Родительская тема принадлежит другому курсу');
      }
    }

    // порядок по умолчанию — в конец списка своего уровня, чтобы не заставлять
    // клиента считать индексы при добавлении темы
    const orderIndex = dto.orderIndex ?? (await this.nextOrderIndex(course, parent));
    return this.topicModel.create({ ...dto, parentId: dto.parentId ?? null, orderIndex });
  }

  /**
   * Следующая позиция темы на своём уровне. Счётчик у каждого уровня свой:
   * у тем верхнего уровня он живёт на курсе, у подтем — на родительской теме.
   *
   * Двигается атомарным $inc: прежнее «прочитать максимум и записать максимум+1»
   * при параллельном создании выдавало всем одно и то же число, и темы садились
   * на одну позицию — порядок в дереве после этого произвольный.
   *
   * Курс и родительская тема уже прочитаны проверками выше, поэтому в обычном
   * случае остаётся ровно один запрос — сам $inc. Разгон счётчика нужен только
   * тому, что заведено до его появления, и случается один раз за всё время.
   */
  private async nextOrderIndex(course: CourseDocument, parent: TopicDocument | null): Promise<number> {
    if (parent) {
      if (parent.subtopicSeq == null) {
        await this.topicModel
          .updateOne(
            { _id: parent._id, subtopicSeq: { $exists: false } },
            { $set: { subtopicSeq: await this.levelEnd(course._id, parent._id) } },
          )
          .exec();
      }
      const updated = await this.topicModel
        .findByIdAndUpdate(parent._id, { $inc: { subtopicSeq: 1 } }, { new: true, projection: 'subtopicSeq' })
        .exec();
      return (updated?.subtopicSeq ?? 1) - 1;
    }

    if (course.topicSeq == null) {
      await this.courseModel
        .updateOne(
          { _id: course._id, topicSeq: { $exists: false } },
          { $set: { topicSeq: await this.levelEnd(course._id, null) } },
        )
        .exec();
    }
    const updated = await this.courseModel
      .findByIdAndUpdate(course._id, { $inc: { topicSeq: 1 } }, { new: true, projection: 'topicSeq' })
      .exec();
    return (updated?.topicSeq ?? 1) - 1;
  }

  /** Позиция сразу за концом уровня — с неё разгоняется счётчик */
  private async levelEnd(courseId: unknown, parentId: unknown): Promise<number> {
    const last = await this.topicModel
      .findOne({ courseId: refMatch(courseId), parentId: parentId ? refMatch(parentId) : null })
      .sort({ orderIndex: -1 })
      .select('orderIndex')
      .lean()
      .exec();
    return (last?.orderIndex ?? -1) + 1;
  }

  /** Плоский список: дерево собирает клиент — глубина всего два уровня */
  async findByCourse(user: UserDocument, courseId: string) {
    // видимость курса проверяется и здесь, а не только в его карточке: иначе
    // структура черновика читается по courseId в обход закрытой карточки
    await this.access.assertCourseVisible(user, courseId);
    const topics = await this.topicModel
      .find({ courseId: refMatch(courseId) })
      .sort({ orderIndex: 1, _id: 1 })
      .exec();

    // демо-ученику курс видно частично: остальные темы не отдаём даже списком
    const scope = await this.access.demoScopeIfNeeded(user, courseId);
    if (!scope) return topics;
    return topics.filter((t) => scope.has(t._id.toString()));
  }

  /**
   * Что закрыто демо-ученику в курсе — чтобы показать закрытые разделы серыми
   * с замком и было видно, сколько всего в полном курсе. Отдаём только
   * названия разделов верхнего уровня и число закрытых уроков в них, без
   * подтем, уроков и материалов. Не демо (или курс открыт целиком) — пусто.
   */
  async lockedForDemo(user: UserDocument, courseId: string) {
    await this.access.assertCourseVisible(user, courseId);
    const scope = await this.access.demoScopeIfNeeded(user, courseId);
    if (!scope) return [];

    const topics = await this.topicModel
      .find({ courseId: refMatch(courseId) })
      .sort({ orderIndex: 1, _id: 1 })
      .select('_id title parentId orderIndex')
      .lean()
      .exec();
    const lessons = await this.lessonModel
      .find({ topicId: refMatch(topics.map((t) => String(t._id))), isPublished: true })
      .select('_id topicId')
      .lean()
      .exec();

    // корень каждой темы: уроки подтем считаем в их раздел верхнего уровня
    const parentOf = new Map(topics.map((t) => [String(t._id), t.parentId ? String(t.parentId) : null]));
    const rootOf = (id: string): string => {
      let cur = id;
      for (let i = 0; i < 10; i++) {
        const p = parentOf.get(cur);
        if (!p || !parentOf.has(p)) return cur;
        cur = p;
      }
      return cur;
    };

    const stats = new Map<string, { total: number; locked: number }>();
    for (const l of lessons) {
      const topicId = String(l.topicId);
      const root = rootOf(topicId);
      const s = stats.get(root) ?? { total: 0, locked: 0 };
      s.total++;
      let open = scope.has(topicId);
      if (open) {
        const allow = this.access.demoLessonAllowlist(user, courseId, topicId);
        if (allow && !allow.has(String(l._id))) open = false;
      }
      if (!open) s.locked++;
      stats.set(root, s);
    }

    return topics
      .filter((t) => !t.parentId || !parentOf.has(String(t.parentId)))
      .map((t) => {
        const s = stats.get(String(t._id)) ?? { total: 0, locked: 0 };
        return {
          _id: String(t._id),
          title: t.title,
          orderIndex: t.orderIndex,
          lockedLessons: s.locked,
          // раздел целиком закрыт, а не только часть уроков в нём
          fullyLocked: s.locked === s.total,
        };
      })
      .filter((t) => t.lockedLessons > 0);
  }

  async findOne(user: UserDocument, id: string) {
    const topic = await this.topicModel.findById(id).exec();
    if (!topic) throw new NotFoundException('Тема не найдена');
    await this.access.assertCourseVisible(user, topic.courseId.toString());

    // прямая ссылка на тему вне демо-охвата — тоже «не найдена», а не 403:
    // по коду ответа не должно быть видно, что дальше вообще что-то есть
    const scope = await this.access.demoScopeIfNeeded(user, topic.courseId.toString());
    if (scope && !scope.has(id)) throw new NotFoundException('Тема не найдена');

    return topic;
  }

  async update(user: UserDocument, id: string, dto: UpdateTopicDto) {
    const topic = await this.access.assertTopic(user, id);

    // смена родителя: проверяем те же инварианты, что и при создании, иначе
    // через PATCH можно построить третий уровень вложенности
    if (dto.parentId) {
      if (dto.parentId === id) throw new BadRequestException('Тема не может быть вложена сама в себя');
      const parent = await this.access.assertTopic(user, dto.parentId);
      if (parent.parentId) throw new BadRequestException('Подтему нельзя вложить в другую подтему');
      if (parent.courseId.toString() !== topic.courseId.toString()) {
        throw new BadRequestException('Родительская тема принадлежит другому курсу');
      }
      if (await this.topicModel.exists({ parentId: id })) {
        throw new BadRequestException('У темы есть подтемы — её нельзя сделать подтемой');
      }
    }

    return this.topicModel.findByIdAndUpdate(id, dto, { new: true }).exec();
  }

  async remove(user: UserDocument, id: string) {
    await this.access.assertTopic(user, id);

    // подтемы удаляем вместе с родителем: иначе они остаются в базе
    // без пути к ним и не видны ни в одном дереве
    const subs = await this.topicModel.find({ parentId: refMatch(id) }).select('_id').lean().exec();
    const removed = [id, ...subs.map((t) => String(t._id))];

    // уроки удалённых тем — туда же: интерфейс обещает «вместе с уроками»,
    // а без этого они оставались в базе навсегда и ничем не были достижимы
    await this.lessonModel.deleteMany({ topicId: refMatch(removed) }).exec();
    await this.topicModel.deleteMany({ parentId: refMatch(id) }).exec();
    await this.topicModel.findByIdAndDelete(id).exec();
    return { deleted: true };
  }

  /** Массовая перестановка: одним запросом, а не N обновлениями с клиента */
  async reorder(user: UserDocument, courseId: string, dto: ReorderDto) {
    await this.access.assertCourse(user, courseId);
    await this.topicModel.bulkWrite(
      dto.ids.map((id, index) => ({
        updateOne: { filter: { _id: id, courseId: refMatch(courseId) }, update: { $set: { orderIndex: index } } },
      })),
    );
    return this.findByCourse(user, courseId);
  }
}
