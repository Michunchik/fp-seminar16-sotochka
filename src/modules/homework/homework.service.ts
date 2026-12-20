import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../../schemas/notification.schema';
import { IntegrationService } from '../integration/integration.service';
import { isRestrictedDemo } from '../../common/demo-access';
import { refMatch } from '../../common/ref-match';
import { Homework, HomeworkDocument } from '../../schemas/homework.schema';
import {
  HomeworkSubmission,
  HomeworkSubmissionDocument,
  SubmissionStatus,
} from '../../schemas/homework-submission.schema';
import { Attempt, AttemptDocument, AttemptStatus } from '../../schemas/attempt.schema';
import { Test, TestDocument } from '../../schemas/test.schema';
import { TestSnapshot, TestSnapshotDocument } from '../../schemas/test-snapshot.schema';
import { TestAttempt, TestAttemptDocument } from '../../schemas/test-attempt.schema';
import { User, UserDocument, UserRole } from '../../schemas/user.schema';
import {
  CreateHomeworkDto,
  GradeHomeworkDto,
  SubmitHomeworkDto,
  UpdateHomeworkDto,
} from './dto/homework.dto';

/**
 * Идентификатор прикреплённого теста независимо от того, подставил ли
 * populate вместо ссылки сам документ.
 */
const testIdOf = (homework: { testId: unknown }): unknown =>
  (homework.testId as { _id?: unknown } | null)?._id ?? homework.testId;

@Injectable()
export class HomeworkService {
  constructor(
    @InjectModel(Homework.name) private homeworkModel: Model<HomeworkDocument>,
    @InjectModel(HomeworkSubmission.name) private submissionModel: Model<HomeworkSubmissionDocument>,
    @InjectModel(Attempt.name) private attemptModel: Model<AttemptDocument>,
    @InjectModel(Test.name) private testModel: Model<TestDocument>,
    @InjectModel(TestSnapshot.name) private testSnapshotModel: Model<TestSnapshotDocument>,
    @InjectModel(TestAttempt.name) private testAttemptModel: Model<TestAttemptDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private integration: IntegrationService,
    private notifications: NotificationsService,
  ) {}

  /**
   * Получатели задания: существуют, это ученики и они не на демо-доступе.
   * Общая для create и update — раньше её проходила только выдача, и через
   * PATCH демо-ученика можно было добавить в готовое задание.
   */
  private async assertBound(user: UserDocument, studentIds: string[]) {
    if (user.role === UserRole.ADMIN) return;
    const bound = await this.integration.boundStudentIds(user);
    if (studentIds.some((id) => !bound.has(String(id)))) {
      throw new ForbiddenException('Задания можно выдавать только ученикам, привязанным к вам');
    }
  }

  private async assertRecipients(studentIds: string[]) {
    const students = await this.userModel
      .find({ _id: { $in: studentIds }, role: UserRole.STUDENT })
      .select('_id fullName studentProfile')
      .lean()
      .exec();

    if (students.length !== new Set(studentIds.map(String)).size) {
      throw new BadRequestException('Кто-то из выбранных не найден или не является учеником');
    }

    const demo = students.filter((s) => isRestrictedDemo(s.studentProfile));
    if (demo.length > 0) {
      throw new BadRequestException(
        `Домашние задания доступны на полном доступе. Демо-аккаунт: ${demo
          .map((s) => s.fullName)
          .join(', ')}`,
      );
    }
  }

  /**
   * Задание может менять, оценивать и читать в нём работы только выдавший его
   * учитель (или админ). Раньше проверки не было: любой учитель мог удалить
   * или оценить чужое.
   */
  private async assertCanManage(id: string, user: UserDocument) {
    const homework = await this.homeworkModel.findById(id).select('teacherId').lean().exec();
    if (!homework) throw new NotFoundException('Домашнее задание не найдено');
    if (user.role !== UserRole.ADMIN && String(homework.teacherId) !== String(user._id)) {
      throw new ForbiddenException('Это задание выдано другим преподавателем');
    }
  }

  /**
   * Выдача задания.
   *
   * Адресаты проверяются здесь, а не только в форме: демо-аккаунт живёт
   * внутри четырёх выбранных курсов, домашние задания в него не входят, и
   * это граница платного доступа — спрятать пункт в интерфейсе мало.
   */
  async create(user: UserDocument, dto: CreateHomeworkDto) {
    const teacherId = user._id.toString();
    await this.assertBound(user, dto.studentIds);
    await this.assertRecipients(dto.studentIds);

    if (dto.testId) {
      const test = await this.testModel.findById(dto.testId).select('_id').lean().exec();
      if (!test) throw new BadRequestException('Прикреплённый тест не найден');
    }

    if (dto.snapshotId) {
      // Свой вариант — чужой прикрепить нельзя, даже зная его testId.
      const snapshot = await this.testSnapshotModel
        .findOne({ testId: dto.snapshotId, createdBy: teacherId })
        .select('_id')
        .lean()
        .exec();
      if (!snapshot) throw new BadRequestException('Вариант не найден среди ваших в тренажёре');
    }

    const created = await this.homeworkModel.create({
      ...dto,
      teacherId,
      lessonId: dto.lessonId ?? null,
      testId: dto.testId ?? null,
      snapshotId: dto.snapshotId ?? null,
      dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
    });

    // колокольчик ученикам: не ждём и не роняем выдачу, если уведомление не вышло
    const due = dto.dueDate
      ? ` · до ${new Date(dto.dueDate).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}`
      : '';
    void this.notifications.notifyMany(dto.studentIds, {
      type: NotificationType.HOMEWORK_ASSIGNED,
      title: 'Новое домашнее задание',
      body: `${user.fullName}: «${dto.title}»${due}`,
      link: '/dashboard/student#homework',
    });

    return created;
  }

  // ссылка на урок сверяется через refMatch: в базе она лежит и строкой, и
  // ObjectId, а сырой фильтр видит только одну форму и молча теряет домашку
  findByLesson(lessonId: string, user: UserDocument) {
    const filter: Record<string, unknown> = { lessonId: refMatch(lessonId) };
    // Ученик видит только выданное ему, учитель — только своё; раньше
    // список по уроку отдавался любому вошедшему целиком.
    if (user.role === UserRole.STUDENT) {
      if (isRestrictedDemo(user.studentProfile)) return Promise.resolve([]);
      filter.studentIds = refMatch(user._id.toString());
    } else if (user.role === UserRole.TEACHER) {
      filter.teacherId = refMatch(user._id.toString());
    }
    return this.homeworkModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  /**
   * Задания, выданные этим преподавателем, вместе с состоянием по каждому
   * ученику: сдал ли работу, прошёл ли прикреплённый тест и с каким баллом.
   *
   * Результат теста берётся из тех же attempts, куда его кладёт обычное
   * прохождение: прикреплённый тест — это ссылка на тест платформы, а не
   * его копия, поэтому и второй логики проверки не нужно.
   */
  async findByTeacher(teacherId: string) {
    const homework = await this.homeworkModel
      .find({ teacherId: refMatch(teacherId) })
      .populate('studentIds', 'fullName email')
      .populate('testId', 'title maxScore')
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    if (homework.length === 0) return [];

    const ids = homework.map((h) => h._id);
    // populate уже заменил ссылки документами, поэтому идентификатор берём
    // из объекта: сравнение с попытками по самому объекту не совпадает ни с
    // чем и молча оставляет результат теста пустым.
    const testIds = homework.map(testIdOf).filter(Boolean);
    const snapshotIds = [...new Set(homework.map((h) => h.snapshotId).filter(Boolean))] as string[];
    const studentIds = homework.flatMap((h) => (h.studentIds ?? []).map((s: any) => s?._id ?? s));

    // Все ссылки сверяем через refMatch: в базе они лежат и строкой, и
    // ObjectId, а сырой $in видит только одну форму — по второй результат
    // теста молча не находился, хотя попытка была сдана.
    const [submissions, attempts, snapshots, snapshotAttempts] = await Promise.all([
      this.submissionModel.find({ homeworkId: refMatch(ids) }).lean().exec(),
      // При пустом testIds условие не совпадает ни с чем, и запрос
      // возвращается сразу — отдельная ветка «тестов нет» не нужна
      this.attemptModel
        .find({
          testId: refMatch(testIds),
          studentId: refMatch(studentIds),
          status: AttemptStatus.COMPLETED,
        })
        .sort({ submittedAt: -1 })
        .lean()
        .exec(),
      // Свои варианты из тренажёра — второй, параллельный источник
      // прикреплённого теста (см. Homework.snapshotId), со своей
      // коллекцией попыток, не пересекающейся с attempts выше.
      snapshotIds.length
        ? this.testSnapshotModel.find({ testId: { $in: snapshotIds } }).select('testId title').lean().exec()
        : ([] as { testId: string; title: string }[]),
      snapshotIds.length
        ? this.testAttemptModel
            .find({ testId: { $in: snapshotIds }, userId: { $in: studentIds.map(String) } })
            .sort({ createdAt: -1 })
            .lean()
            .exec()
        : ([] as (TestAttempt & { _id: Types.ObjectId })[]),
    ]);

    const submissionKey = (h: unknown, s: unknown) => `${String(h)}:${String(s)}`;
    const bySubmission = new Map(
      submissions.map((s) => [submissionKey(s.homeworkId, s.studentId), s]),
    );
    // Попыток может быть несколько; список отсортирован по убыванию даты,
    // поэтому первая встреченная — последняя по времени.
    const byAttempt = new Map<string, (typeof attempts)[number]>();
    attempts.forEach((a) => {
      const key = submissionKey(a.testId, a.studentId);
      if (!byAttempt.has(key)) byAttempt.set(key, a);
    });

    const snapshotTitleById = new Map(snapshots.map((s) => [s.testId, s.title]));
    const bySnapshotAttempt = new Map<string, (typeof snapshotAttempts)[number]>();
    snapshotAttempts.forEach((a) => {
      const key = submissionKey(a.testId, a.userId);
      if (!bySnapshotAttempt.has(key)) bySnapshotAttempt.set(key, a);
    });

    return homework.map((h) => ({
      ...h,
      snapshotTitle: h.snapshotId ? (snapshotTitleById.get(h.snapshotId) ?? null) : null,
      students: (h.studentIds ?? []).map((s: any) => {
        const studentId = s?._id ?? s;
        const submission = bySubmission.get(submissionKey(h._id, studentId));
        const attempt = h.testId ? byAttempt.get(submissionKey(testIdOf(h), studentId)) : undefined;
        const snapshotAttempt = h.snapshotId
          ? bySnapshotAttempt.get(submissionKey(h.snapshotId, studentId))
          : undefined;
        return {
          id: String(studentId),
          fullName: s?.fullName ?? '—',
          email: s?.email ?? null,
          submission: submission
            ? {
                submittedAt: submission.submittedAt,
                grade: submission.grade,
                teacherComment: submission.teacherComment,
                gradedAt: submission.gradedAt,
                status: submission.status,
                textContent: submission.textContent,
                fileUrl: submission.fileUrl,
              }
            : null,
          testResult: attempt
            ? {
                score: attempt.score,
                maxScore: (h.testId as { maxScore?: number } | null)?.maxScore ?? null,
                submittedAt: attempt.submittedAt,
                attemptId: String(attempt._id),
              }
            : snapshotAttempt
              ? {
                  score: snapshotAttempt.score,
                  maxScore: snapshotAttempt.maxScore,
                  submittedAt: snapshotAttempt.createdAt,
                  // Попытка по варианту разбирается своим экраном: у банка
                  // свой формат заданий и своя коллекция попыток.
                  attemptId: null,
                  snapshotAttemptId: String(snapshotAttempt._id),
                }
              : null,
        };
      }),
    }));
  }

  /** Задания, выданные лично этому ученику. */
  async findForStudent(student: UserDocument) {
    // Демо-доступ домашних заданий не включает — возвращаем пусто, а не
    // ошибку: раздел просто не наполняется, ломать кабинет незачем.
    if (isRestrictedDemo(student.studentProfile)) return [];

    const homework = await this.homeworkModel
      .find({ studentIds: refMatch(student._id.toString()) })
      .populate('teacherId', 'fullName')
      .populate('testId', 'title maxScore')
      .sort({ dueDate: 1, createdAt: -1 })
      .lean()
      .exec();

    if (homework.length === 0) return [];

    const snapshotIds = [...new Set(homework.map((h) => h.snapshotId).filter(Boolean))] as string[];

    const [submissions, attempts, snapshots, snapshotAttempts] = await Promise.all([
      this.submissionModel
        .find({
          homeworkId: refMatch(homework.map((h) => h._id)),
          studentId: refMatch(student._id),
        })
        .lean()
        .exec(),
      this.attemptModel
        .find({
          // после populate в testId лежит документ теста, а не ссылка
          testId: refMatch(homework.map(testIdOf).filter(Boolean)),
          studentId: refMatch(student._id),
          status: AttemptStatus.COMPLETED,
        })
        .sort({ submittedAt: -1 })
        .lean()
        .exec(),
      snapshotIds.length
        ? this.testSnapshotModel.find({ testId: { $in: snapshotIds } }).select('testId title').lean().exec()
        : ([] as { testId: string; title: string }[]),
      snapshotIds.length
        ? this.testAttemptModel
            .find({ testId: { $in: snapshotIds }, userId: student._id.toString() })
            .sort({ createdAt: -1 })
            .lean()
            .exec()
        : ([] as (TestAttempt & { _id: Types.ObjectId })[]),
    ]);

    const bySubmission = new Map(submissions.map((s) => [String(s.homeworkId), s]));
    const byAttempt = new Map<string, (typeof attempts)[number]>();
    attempts.forEach((a) => {
      if (!byAttempt.has(String(a.testId))) byAttempt.set(String(a.testId), a);
    });
    const snapshotTitleById = new Map(snapshots.map((s) => [s.testId, s.title]));
    const bySnapshotAttempt = new Map<string, (typeof snapshotAttempts)[number]>();
    snapshotAttempts.forEach((a) => {
      if (!bySnapshotAttempt.has(a.testId)) bySnapshotAttempt.set(a.testId, a);
    });

    return homework.map((h) => {
      const submission = bySubmission.get(String(h._id));
      const attempt = h.testId ? byAttempt.get(String(testIdOf(h))) : undefined;
      const snapshotAttempt = h.snapshotId ? bySnapshotAttempt.get(h.snapshotId) : undefined;
      return {
        ...h,
        snapshotTitle: h.snapshotId ? (snapshotTitleById.get(h.snapshotId) ?? null) : null,
        submission: submission
          ? {
              submittedAt: submission.submittedAt,
              grade: submission.grade,
              status: submission.status,
              teacherComment: submission.teacherComment,
              gradedAt: submission.gradedAt,
            }
          : null,
        testResult: attempt
          ? {
              score: attempt.score,
              maxScore: (h.testId as { maxScore?: number } | null)?.maxScore ?? null,
              submittedAt: attempt.submittedAt,
            }
          : snapshotAttempt
            ? {
                score: snapshotAttempt.score,
                maxScore: snapshotAttempt.maxScore,
                submittedAt: snapshotAttempt.createdAt,
                snapshotAttemptId: String(snapshotAttempt._id),
              }
            : null,
      };
    });
  }

  async findOne(id: string, user: UserDocument) {
    const homework = await this.homeworkModel.findById(id).exec();
    if (!homework) throw new NotFoundException('Домашнее задание не найдено');
    const mine =
      user.role === UserRole.ADMIN ||
      String(homework.teacherId) === String(user._id) ||
      (homework.studentIds ?? []).some((sid) => String(sid) === String(user._id));
    if (!mine) throw new ForbiddenException('Это задание вам не выдано');
    return homework;
  }

  async update(id: string, dto: UpdateHomeworkDto, user: UserDocument) {
    await this.assertCanManage(id, user);
    if (dto.studentIds) {
      await this.assertBound(user, dto.studentIds);
      await this.assertRecipients(dto.studentIds);
    }
    const homework = await this.homeworkModel
      .findByIdAndUpdate(
        id,
        { ...dto, ...(dto.dueDate ? { dueDate: new Date(dto.dueDate) } : {}) },
        { new: true },
      )
      .exec();
    if (!homework) throw new NotFoundException('Домашнее задание не найдено');
    return homework;
  }

  async remove(id: string, user: UserDocument) {
    await this.assertCanManage(id, user);
    const result = await this.homeworkModel.findByIdAndDelete(id).exec();
    if (!result) throw new NotFoundException('Домашнее задание не найдено');
    // Сданные работы без задания — мусор, который никто уже не откроет
    await this.submissionModel.deleteMany({ homeworkId: id }).exec();
    return { deleted: true };
  }

  async submit(homeworkId: string, studentId: string, dto: SubmitHomeworkDto) {
    if (!dto.fileUrl && !dto.textContent) {
      throw new BadRequestException('Нужно прикрепить файл или текст ответа');
    }

    // Задание выдаётся поимённо, поэтому сдать чужое нельзя: без этой
    // проверки любой ученик мог бы отправить работу по чужому id.
    const homework = await this.homeworkModel.findById(homeworkId).lean().exec();
    if (!homework) throw new NotFoundException('Домашнее задание не найдено');
    const assigned = (homework.studentIds ?? []).some((id) => String(id) === studentId);
    if (!assigned) throw new ForbiddenException('Это задание выдано не вам');

    // upsert: повторная отправка перезаписывает предыдущую (уникальный индекс homeworkId+studentId)
    return this.submissionModel.findOneAndUpdate(
      { homeworkId, studentId },
      {
        homeworkId,
        studentId,
        fileUrl: dto.fileUrl ?? null,
        textContent: dto.textContent ?? null,
        submittedAt: new Date(),
        status: SubmissionStatus.PENDING,
        grade: null,
        gradedAt: null,
        gradedBy: null,
        teacherComment: null,
      },
      { upsert: true, new: true },
    ).then(async (submission) => {
      // учителю: работа сдана. Имя ученика берём отдельным запросом — в submit его нет.
      const student = await this.userModel.findById(studentId).select('fullName').lean().exec();
      void this.notifications.notify(String(homework.teacherId), {
        type: NotificationType.HOMEWORK_SUBMITTED,
        title: 'Работа сдана',
        body: `${student?.fullName ?? 'Ученик'}: «${homework.title}»`,
        link: '/dashboard/teacher#homework',
        groupKey: `hw-submitted:${homeworkId}:${studentId}`,
      });
      return submission;
    });
  }

  async grade(homeworkId: string, dto: GradeHomeworkDto, user: UserDocument) {
    if (!Types.ObjectId.isValid(dto.studentId)) throw new BadRequestException('Некорректный ученик');
    if (!Number.isInteger(dto.grade) || dto.grade < 2 || dto.grade > 5) {
      throw new BadRequestException('Оценка - целое число от 2 до 5');
    }
    if ((dto.teacherComment ?? '').length > 2000) {
      throw new BadRequestException('Комментарий до 2000 символов');
    }
    await this.assertCanManage(homeworkId, user);
    const homework = await this.homeworkModel
      .findById(homeworkId)
      .select('title studentIds testId snapshotId')
      .lean()
      .exec();
    if (!homework) throw new NotFoundException('Домашнее задание не найдено');
    if (!(homework.studentIds ?? []).some((sid) => String(sid) === String(dto.studentId))) {
      throw new BadRequestException('Это задание не выдано выбранному ученику');
    }

    const gradeFields = {
      grade: dto.grade,
      teacherComment: dto.teacherComment?.trim() || null,
      gradedAt: new Date(),
      gradedBy: user._id,
      status: SubmissionStatus.GRADED,
    };
    // К заданию с тестом работа текстом необязательна: автоматический балл
    // остаётся как есть, а оценку преподавателя можно поставить и без сдачи.
    const gradeWithoutSubmission = !!(homework.testId || homework.snapshotId);
    const previous = await this.submissionModel
      .findOne({ homeworkId, studentId: dto.studentId })
      .select('grade teacherComment')
      .lean()
      .exec();
    const submission = await this.submissionModel.findOneAndUpdate(
      { homeworkId, studentId: dto.studentId },
      gradeWithoutSubmission
        ? { $set: gradeFields, $setOnInsert: { submittedAt: null, textContent: null, fileUrl: null } }
        : gradeFields,
      gradeWithoutSubmission ? { new: true, upsert: true, setDefaultsOnInsert: true } : { new: true },
    );
    if (!submission) throw new NotFoundException('Работа ученика по этому ДЗ не найдена');

    // повторное сохранение той же оценки с тем же комментарием - не повод звать ученика снова
    const unchanged =
      previous?.grade === dto.grade && (previous.teacherComment ?? null) === gradeFields.teacherComment;
    if (!unchanged) void this.notifications.notify(dto.studentId, {
      type: NotificationType.HOMEWORK_GRADED,
      title: 'Домашнее задание проверено',
      body: `«${homework.title ?? 'ДЗ'}»: оценка ${dto.grade}${dto.teacherComment ? `. ${dto.teacherComment}` : ''}`,
      link: '/dashboard/student#homework',
    });
    return submission;
  }

  async findSubmissions(homeworkId: string, user: UserDocument) {
    await this.assertCanManage(homeworkId, user);
    return this.submissionModel
      .find({ homeworkId })
      .populate('studentId', 'fullName email')
      .sort({ submittedAt: -1 })
      .exec();
  }
}
