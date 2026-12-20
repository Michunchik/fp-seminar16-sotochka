import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { refMatch } from '../../common/ref-match';
import { TestAttempt, TestAttemptDocument } from '../../schemas/test-attempt.schema';
import { Attempt, AttemptDocument, AttemptStatus } from '../../schemas/attempt.schema';
import { Test, TestDocument, QuestionType, Question } from '../../schemas/test.schema';
import { Group, GroupDocument } from '../../schemas/group.schema';
import { User, UserDocument, UserRole } from '../../schemas/user.schema';
import { Homework, HomeworkDocument } from '../../schemas/homework.schema';
import { ContentAccessService } from '../content/content-access.service';
import { TestsService } from '../tests/tests.service';
import { AnswerInputDto } from '../tests/dto/submit-attempt.dto';

export interface JournalFilter {
  studentId?: string;
  groupId?: string;
  dateFrom?: string;
  dateTo?: string;
}

@Injectable()
export class AttemptsService {
  constructor(
    @InjectModel(Attempt.name) private attemptModel: Model<AttemptDocument>,
    @InjectModel(Test.name) private testModel: Model<TestDocument>,
    @InjectModel(Group.name) private groupModel: Model<GroupDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Homework.name) private homeworkModel: Model<HomeworkDocument>,
    @InjectModel(TestAttempt.name) private testAttemptModel: Model<TestAttemptDocument>,
    private testsService: TestsService,
    private access: ContentAccessService,
  ) {}

  /**
   * Тест ученику доступен, если он выдан ему в ДЗ или лежит в уроке, который
   * ему разрешён (публикация, демо-охват). Раньше проверки не было: любой
   * ученик мог запустить любой тест любого курса по id.
   */
  private async assertStudentMayTakeTest(test: { _id: unknown; lessonId?: unknown }, user: UserDocument) {
    const assigned = await this.homeworkModel
      .exists({ testId: refMatch(String(test._id)), studentIds: refMatch(String(user._id)) })
      .exec();
    if (assigned) return;
    if (await this.access.studentMayUseLesson(user, test.lessonId)) return;
    throw new ForbiddenException('Этот тест вам недоступен');
  }

  /**
   * Результаты тестов ученика для плашек «Пройден» и сводки курса: по каждому
   * testId последняя попытка и лучшая. userId берётся только из токена - чужие
   * попытки отсюда не достать. Ключ testId - id снапшота (t_xxxxxxxx), под ним
   * же пишет /v1/public/test/:id/submit, поэтому годится и для тестов курса,
   * и для практики.
   */
  async findMyLatest(user: UserDocument, testIds?: string[]) {
    const userId = String(user._id);
    // Лимит 300 id на запрос: клиент (apps/web/lib/test-attempts.ts, CHUNK) режет на пачки по 300.
    // Менять оба числа вместе.
    const ids = (testIds ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 300);
    const filter: Record<string, unknown> = { userId };
    if (ids.length) filter.testId = { $in: ids };
    const rows = await this.testAttemptModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(2000)
      .select('testId score maxScore percentage spentTimeSeconds createdAt completedAt')
      .lean()
      .exec();
    const byTest = new Map<string, any>();
    for (const r of rows) {
      const at = (r.completedAt ?? r.createdAt) as Date | undefined;
      const item = { testId: r.testId, score: r.score, maxScore: r.maxScore, percentage: r.percentage, spentTimeSeconds: r.spentTimeSeconds, submittedAt: at ? new Date(at).toISOString() : null };
      const cur = byTest.get(r.testId);
      if (!cur) byTest.set(r.testId, { ...item, best: { score: r.score, maxScore: r.maxScore, percentage: r.percentage }, attemptsCount: 1 });
      else {
        cur.attemptsCount += 1;
        if (r.percentage > cur.best.percentage) cur.best = { score: r.score, maxScore: r.maxScore, percentage: r.percentage };
      }
    }
    return [...byTest.values()];
  }

  async start(testId: string, user: UserDocument) {
    const studentId = String(user._id);
    const test = await this.testsService.findOneFull(testId);
    await this.assertStudentMayTakeTest(test, user);

    // попытки считаются через refMatch: ссылки лежат в базе в двух формах, и
    // сырой фильтр не увидел бы прошлые попытки — лимит перестал бы работать
    const previousCount = await this.attemptModel.countDocuments({
      testId: refMatch(testId),
      studentId: refMatch(studentId),
    });
    if (previousCount >= test.maxAttempts) {
      throw new BadRequestException('Превышено максимальное число попыток для этого теста');
    }

    const attempt = await this.attemptModel.create({
      testId,
      studentId,
      startedAt: new Date(),
      status: AttemptStatus.IN_PROGRESS,
      answers: [],
    });

    return { attemptId: attempt._id, test: this.testsService.sanitizeForStudent(test) };
  }

  async submit(studentId: string, attemptId: string, answers: AnswerInputDto[]) {
    const attempt = await this.attemptModel.findById(attemptId).exec();
    if (!attempt) throw new NotFoundException('Попытка не найдена');
    if (attempt.studentId.toString() !== studentId) {
      throw new ForbiddenException('Это не ваша попытка');
    }
    if (attempt.status === AttemptStatus.COMPLETED) {
      throw new BadRequestException('Попытка уже завершена');
    }

    const test = await this.testsService.findOneFull(attempt.testId.toString());
    const questionById = new Map(test.questions.map((q) => [(q as any)._id.toString(), q]));

    let totalScore = 0;
    const gradedAnswers = answers.map((a) => {
      const question = questionById.get(a.questionId);
      if (!question) {
        return { questionId: new Types.ObjectId(a.questionId), response: a.response, isCorrect: null, pointsAwarded: null, teacherComment: null };
      }
      const { isCorrect, pointsAwarded } = gradeAnswer(question, a.response);
      if (pointsAwarded) totalScore += pointsAwarded;
      return {
        questionId: new Types.ObjectId(a.questionId),
        response: a.response,
        isCorrect,
        pointsAwarded,
        teacherComment: null,
      };
    });

    attempt.answers = gradedAnswers as any;
    attempt.status = AttemptStatus.COMPLETED;
    attempt.submittedAt = new Date();
    attempt.score = totalScore;
    await attempt.save();

    return attempt;
  }

  // Учитель проверяет ESSAY-ответ и score пересчитывается.
  async gradeEssayAnswer(
    user: UserDocument,
    attemptId: string,
    questionId: string,
    pointsAwarded: number,
    teacherComment?: string,
  ) {
    const attempt = await this.attemptModel.findById(attemptId).exec();
    if (!attempt) throw new NotFoundException('Попытка не найдена');
    await this.assertCanAccessAttempt(attempt.studentId, user);

    const answer = attempt.answers.find((a) => a.questionId.toString() === questionId);
    if (!answer) throw new NotFoundException('Ответ на вопрос не найден в попытке');

    answer.pointsAwarded = pointsAwarded;
    answer.isCorrect = pointsAwarded > 0;
    answer.teacherComment = teacherComment ?? null;

    attempt.score = attempt.answers.reduce((sum, a) => sum + (a.pointsAwarded ?? 0), 0);
    await attempt.save();
    return attempt;
  }

  /**
   * Попытка вместе с текстом вопросов и правильными ответами — учителю, чтобы
   * разобрать с учеником, где ошибка, а не только видеть итоговый балл.
   * Вопросы лежат в Test отдельно от Attempt (см. test.schema.ts), поэтому
   * подтягиваются вторым запросом и сшиваются с ответами по questionId.
   */
  async findOne(id: string, user: UserDocument) {
    const attempt = await this.attemptModel
      .findById(id)
      .populate('studentId', 'fullName email')
      .populate('testId', 'title type maxScore')
      .lean()
      .exec();
    if (!attempt) throw new NotFoundException('Попытка не найдена');
    await this.assertCanAccessAttempt(attempt.studentId, user);

    const testId = (attempt.testId as { _id?: unknown } | null)?._id ?? attempt.testId;
    const test = await this.testModel.findById(testId).select('questions').lean().exec();
    const questionById = new Map((test?.questions ?? []).map((q) => [String((q as any)._id), q]));

    return {
      ...attempt,
      answers: attempt.answers.map((a) => ({
        ...a,
        question: questionById.get(String(a.questionId)) ?? null,
      })),
    };
  }

  /**
   * Ученики учителя из двух источников: старые группы (Group.teacherId) и
   * прямое закрепление администратором (studentProfile.teacherIds, см.
   * UsersService.setStudentTeachers) — группа не единственный способ
   * закрепить ученика за учителем.
   */
  private async teacherStudentIds(teacherId: string): Promise<string[]> {
    const [groups, directStudents] = await Promise.all([
      this.groupModel.find({ teacherId: refMatch(teacherId) }).select('students').lean().exec(),
      this.userModel
        .find({ role: UserRole.STUDENT, 'studentProfile.teacherIds': refMatch(teacherId) })
        .select('_id')
        .lean()
        .exec(),
    ]);
    return [...new Set([...groups.flatMap((g) => g.students), ...directStudents.map((s) => s._id)].map(String))];
  }

  /**
   * Попытку видит и оценивает: админ — любую, ученик — только свою, учитель —
   * своих учеников. Раньше по id читалась любая попытка любым вошедшим, вместе
   * с текстами вопросов и правильными ответами.
   */
  private async assertCanAccessAttempt(attemptStudent: unknown, user: UserDocument) {
    if (user.role === UserRole.ADMIN) return;
    const studentId = String((attemptStudent as { _id?: unknown } | null)?._id ?? attemptStudent);
    if (user.role === UserRole.STUDENT) {
      if (studentId === String(user._id)) return;
    } else if (user.role === UserRole.TEACHER) {
      if ((await this.teacherStudentIds(String(user._id))).includes(studentId)) return;
    }
    throw new ForbiddenException('Эта попытка вам недоступна');
  }

  // Журнал оценок: фильтры по ученику/группе/датам.
  async findJournal(filter: JournalFilter, restrictToTeacherId?: string) {
    const query: Record<string, unknown> = {};

    // Итоговый список учеников — пересечение всех заданных условий; раньше
    // ограничение учителя затирало фильтр по одному ученику, а чужую группу
    // учитель мог запросить по groupId.
    let studentIds: string[] | null = filter.studentId ? [filter.studentId] : null;

    if (filter.groupId) {
      const group = await this.groupModel.findById(filter.groupId).exec();
      if (!group) throw new NotFoundException('Группа не найдена');
      if (restrictToTeacherId && String(group.teacherId) !== restrictToTeacherId) {
        throw new ForbiddenException('Это не ваша группа');
      }
      const inGroup = group.students.map(String);
      studentIds = studentIds ? studentIds.filter((id) => inGroup.includes(id)) : inGroup;
    }

    if (restrictToTeacherId) {
      const own = await this.teacherStudentIds(restrictToTeacherId);
      studentIds = (studentIds ?? own).filter((id) => own.includes(id));
    }

    // ссылки в базе лежат и строкой, и ObjectId — сравниваем обе формы
    if (studentIds) query.studentId = refMatch(studentIds);

    if (filter.dateFrom || filter.dateTo) {
      query.submittedAt = {
        ...(filter.dateFrom ? { $gte: new Date(filter.dateFrom) } : {}),
        ...(filter.dateTo ? { $lte: new Date(filter.dateTo) } : {}),
      };
    }

    return this.attemptModel
      .find(query)
      .populate('studentId', 'fullName email')
      .populate('testId', 'title type maxScore')
      .sort({ submittedAt: -1 })
      .exec();
  }
}

function gradeAnswer(question: Question, response: unknown): { isCorrect: boolean | null; pointsAwarded: number | null } {
  switch (question.type) {
    case QuestionType.SINGLE: {
      const correctOption = question.options.find((o) => o.isCorrect);
      const correctId = (correctOption as any)?._id?.toString();
      const isCorrect = correctId != null && response === correctId;
      return { isCorrect, pointsAwarded: isCorrect ? question.points : 0 };
    }

    case QuestionType.MULTIPLE: {
      const correctIds = question.options.filter((o) => o.isCorrect).map((o) => (o as any)._id.toString()).sort();
      const responseIds = Array.isArray(response) ? [...response].sort() : [];
      const isCorrect = JSON.stringify(correctIds) === JSON.stringify(responseIds);
      return { isCorrect, pointsAwarded: isCorrect ? question.points : 0 };
    }

    case QuestionType.MATCHING: {
      // response: { [optionId]: chosenMatchKey }
      const map = (response ?? {}) as Record<string, string>;
      const isCorrect = question.options.every((o) => map[(o as any)._id.toString()] === o.matchKey);
      return { isCorrect, pointsAwarded: isCorrect ? question.points : 0 };
    }

    case QuestionType.NUMERIC: {
      const num = Number(response);
      if (Number.isNaN(num) || !question.numericAnswer) return { isCorrect: false, pointsAwarded: 0 };
      const diff = Math.abs(num - question.numericAnswer.correctValue);
      const isCorrect = diff <= (question.numericAnswer.tolerance ?? 0);
      return { isCorrect, pointsAwarded: isCorrect ? question.points : 0 };
    }

    case QuestionType.ESSAY:
    default:
      // ждёт ручной проверки учителем
      return { isCorrect: null, pointsAwarded: null };
  }
}
