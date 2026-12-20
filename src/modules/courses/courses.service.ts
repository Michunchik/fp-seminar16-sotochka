import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { refMatch } from '../../common/ref-match';
import { Course, CourseDocument } from '../../schemas/course.schema';
import { Lesson, LessonDocument } from '../../schemas/lesson.schema';
import { Topic, TopicDocument } from '../../schemas/topic.schema';
import { Subject } from '../../schemas/subject.enum';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { ContentAccessService } from '../content/content-access.service';
import { CreateCourseDto, UpdateCourseDto } from './dto/course.dto';

@Injectable()
export class CoursesService {
  constructor(
    @InjectModel(Course.name) private courseModel: Model<CourseDocument>,
    @InjectModel(Topic.name) private topicModel: Model<TopicDocument>,
    @InjectModel(Lesson.name) private lessonModel: Model<LessonDocument>,
    private access: ContentAccessService,
  ) {}

  async create(user: UserDocument, dto: CreateCourseDto) {
    this.access.assertSubject(user, dto.subject);
    return this.courseModel.create(dto);
  }

  /**
   * Список курсов вместе с объёмом и готовностью каждого.
   *
   * Считается здесь, а не на клиенте: чтобы показать «31 урок, 27 опубликовано»
   * в списке из пяти курсов, фронту пришлось бы сделать десять запросов —
   * по теме и уроку на курс. Здесь это два запроса на весь список.
   *
   * $lookup не используем намеренно: ссылки в базе лежат и строкой, и ObjectId
   * (см. common/ref-match.ts), а lookup сравнивает строго по типу и молча
   * вернул бы нули.
   */
  async findAll(user: UserDocument, subject?: Subject) {
    const courses = await this.courseModel
      .find(this.access.courseFilterFor(user, subject))
      .sort({ subject: 1, title: 1 })
      .lean()
      .exec();
    if (courses.length === 0) return [];

    const topics = await this.topicModel
      .find({ courseId: refMatch(courses.map((c) => c._id)) })
      .select('_id courseId parentId')
      .lean()
      .exec();

    const lessons = await this.lessonModel
      .find({ topicId: refMatch(topics.map((t) => t._id)) })
      .select('_id topicId title isPublished updatedAt')
      .lean()
      .exec();

    const courseOfTopic = new Map(topics.map((t) => [String(t._id), String(t.courseId)]));

    return courses.map((course) => {
      const id = String(course._id);
      const own = topics.filter((t) => String(t.courseId) === id);
      const ownLessons = lessons.filter((l) => courseOfTopic.get(String(l.topicId)) === id);
      // последний правленный урок — точка «продолжить с того же места»
      const last = [...ownLessons].sort(
        (a, b) => +new Date(b.updatedAt ?? 0) - +new Date(a.updatedAt ?? 0),
      )[0];

      return {
        ...course,
        stats: {
          topics: own.filter((t) => !t.parentId).length,
          subtopics: own.filter((t) => t.parentId).length,
          lessons: ownLessons.length,
          publishedLessons: ownLessons.filter((l) => l.isPublished).length,
          lastLessonId: last ? String(last._id) : null,
          lastLessonTitle: last?.title ?? null,
          lastEditedAt: last?.updatedAt ?? course.updatedAt ?? null,
        },
      };
    });
  }

  async findOne(user: UserDocument, id: string) {
    const course = await this.courseModel.findById(id).exec();
    if (!course) throw new NotFoundException('Курс не найден');
    // черновик виден только тем, кто вправе его наполнять
    if (!course.isPublished && !this.access.canAuthorSubject(user, course.subject)) {
      throw new ForbiddenException('Курс ещё не опубликован');
    }
    // ученик «по предметам» не видит неоплаченные курсы
    const paid = this.access.paidCourseScope(user);
    if (course.isPublished && paid && !paid.has(String(course._id))) {
      throw new ForbiddenException('Курс не входит в ваш доступ');
    }
    return course;
  }

  async update(user: UserDocument, id: string, dto: UpdateCourseDto) {
    await this.access.assertCourse(user, id);
    // смена предмета — это и смена владельца прав: проверяем обе стороны,
    // иначе учитель мог бы «увести» курс на предмет, к которому не допущен
    if (dto.subject) this.access.assertSubject(user, dto.subject);

    // Пустой курс опубликовать нельзя: ученик увидел бы его в каталоге и,
    // открыв, не нашёл внутри ни одного урока.
    if (dto.isPublished === true) {
      const topicIds = await this.topicModel
        .find({ courseId: refMatch(id) })
        .select('_id')
        .lean()
        .exec();
      const published = await this.lessonModel
        .countDocuments({ topicId: refMatch(topicIds.map((t) => t._id)), isPublished: true })
        .exec();
      if (published === 0) {
        throw new BadRequestException(
          'В курсе нет ни одного опубликованного урока — публиковать нечего. ' +
            'Опубликуйте хотя бы один урок и повторите.',
        );
      }
    }

    return this.courseModel.findByIdAndUpdate(id, dto, { new: true }).exec();
  }

  async remove(user: UserDocument, id: string) {
    // удаление курса каскадом сносит темы и уроки — оставляем только админу
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('Удалять курсы может только администратор');
    }
    const result = await this.courseModel.findByIdAndDelete(id).exec();
    if (!result) throw new NotFoundException('Курс не найден');
    return { deleted: true };
  }
}
