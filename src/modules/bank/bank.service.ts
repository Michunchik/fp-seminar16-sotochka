import { examDurationMinutes } from '../../common/exam-durations';
import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage } from 'mongoose';
import { createHash, randomBytes } from 'crypto';
import { BankTask, BankTaskDocument, BankAnswerType } from '../../schemas/bank-task.schema';
import { BankTopic, BankTopicDocument } from '../../schemas/bank-topic.schema';
import { TestSnapshot, TestSnapshotDocument } from '../../schemas/test-snapshot.schema';
import { TestAttempt, TestAttemptDocument } from '../../schemas/test-attempt.schema';
import { Homework, HomeworkDocument } from '../../schemas/homework.schema';
import { ALL_SUBJECTS } from '../../schemas/subject.enum';
import { GenerateTestDto } from './dto/generate-test.dto';
import { SubmittedAnswerDto } from './dto/check-answers.dto';
import { CreateSnapshotDto } from './dto/create-snapshot.dto';
import { SubmitSnapshotDto } from './dto/submit-snapshot.dto';
import { SearchTasksDto } from './dto/search-tasks.dto';
import { CreateV1TestDto } from './dto/create-v1-test.dto';
import { SubmitAttemptV1Dto } from './dto/submit-attempt-v1.dto';

import { BankAdminService } from './bank-admin.service';
import {
  andFilter,
  formatCompositeAnswer,
  naturalSortBank,
  normalizeAnswerText,
  notDeletedFilter,
  sha256Hex,
} from './bank-shared.util';
import { gradeShortAnswer } from './answer-grading';

export { formatCompositeAnswer };

export type CheckStatus = 'correct' | 'incorrect' | 'unverifiable' | 'manual' | 'not_found';

const DEFAULT_COUNT = 10;

const normalize = normalizeAnswerText;
const sha256 = sha256Hex;
const naturalSort = naturalSortBank;

@Injectable()
export class BankService {
  constructor(
    @InjectModel(BankTask.name) private taskModel: Model<BankTaskDocument>,
    @InjectModel(BankTopic.name) private topicModel: Model<BankTopicDocument>,
    @InjectModel(TestSnapshot.name) private testSnapshotModel: Model<TestSnapshotDocument>,
    @InjectModel(TestAttempt.name) private testAttemptModel: Model<TestAttemptDocument>,
    @InjectModel(Homework.name) private homeworkModel: Model<HomeworkDocument>,
    private readonly bankAdminService: BankAdminService,
  ) {}

  async listTopics(subject?: string, examType?: string, withCounts = false) {
    const filter: Record<string, any> = {};
    if (subject) filter.subject = subject;
    if (examType && examType !== 'all') {
      if (examType === 'ЕГЭ') {
        filter.$or = [{ exam_type: 'ЕГЭ' }, { exam_type: null }, { exam_type: { $exists: false } }];
      } else {
        filter.exam_type = examType;
      }
    }
    const topics = await this.topicModel.find(filter).sort({ order: 1 }).lean().exec();
    if (!withCounts || topics.length === 0) return topics;

    const counts = await this.taskModel.aggregate<{
      _id: string;
      tasksCount: number;
      checkableCount: number;
    }>([
      { $match: { ...notDeletedFilter(), topic_ids: { $in: topics.map((t) => t._id) } } },
      { $unwind: '$topic_ids' },
      {
        $group: {
          _id: '$topic_ids',
          tasksCount: { $sum: 1 },
          checkableCount: { $sum: { $cond: [{ $in: ['$answer', ['', null]] }, 0, 1] } },
        },
      },
    ]);

    const byTopic = new Map(counts.map((c) => [c._id, c]));
    return topics.map((topic) => ({
      ...topic,
      tasksCount: byTopic.get(topic._id)?.tasksCount ?? 0,
      checkableCount: byTopic.get(topic._id)?.checkableCount ?? 0,
    }));
  }

  /**
   * Публичная статистика банка для лендинга и страниц входа/регистрации —
   * никакого контента заданий, только счётчик, поэтому без авторизации.
   */
  async publicStats() {
    const tasksTotal = await this.taskModel.countDocuments(notDeletedFilter()).exec();
    return { tasksTotal };
  }

  /**
   * Наполнен ли банк. Нужен экрану тренажёра до всякой сборки.
   */
  async status(subject?: string) {
    const filter = subject ? { subject } : {};
    const activeTaskFilter = subject ? { subject, ...notDeletedFilter() } : notDeletedFilter();
    const [tasksTotal, topicsTotal, subjects, examTypes] = await Promise.all([
      this.taskModel.countDocuments(activeTaskFilter).exec(),
      this.topicModel.countDocuments(filter).exec(),
      this.taskModel.distinct('subject', notDeletedFilter()).exec(),
      this.taskModel.distinct('exam_type', activeTaskFilter).exec(),
    ]);
    const rawTypes = (examTypes as string[]).filter(Boolean);
    const standardTypes = ['ЕГЭ', 'ОГЭ', 'Другое'];
    const mergedTypes = Array.from(new Set([...standardTypes, ...rawTypes]));
    const rawSubjects = (subjects as string[]).filter(Boolean);
    const mergedSubjects = Array.from(new Set([...ALL_SUBJECTS, ...rawSubjects])).sort();
    return {
      tasksTotal,
      topicsTotal,
      subjects: mergedSubjects,
      examTypes: mergedTypes,
    };
  }

  /**
   * Реальные номера заданий (exam_task_type) для предмета — сколько их и какие
   * именно, решает база, а не жёстко зашитый диапазон 1–19/1–25. У разных
   * предметов разное число заданий в ЕГЭ (у русского их 27, у математики 19).
   */
  async getExamTaskTypes(subject: string, examType = 'ЕГЭ'): Promise<string[]> {
    const match: Record<string, any> = { subject };
    andFilter(match, notDeletedFilter());
    if (examType && examType !== 'all') {
      if (examType === 'ЕГЭ') {
        andFilter(match, { $or: [{ exam_type: 'ЕГЭ' }, { exam_type: null }, { exam_type: { $exists: false } }] });
      } else {
        match.exam_type = examType;
      }
    }
    const raw = await this.taskModel.distinct('exam_task_type', match).exec();
    return (raw as string[]).filter((v) => v != null && String(v).trim() !== '').sort(naturalSort);
  }

  /**
   * Поиск по банку заданий для Конструктора тестов (v1).
   * Поддерживает фильтры:
   * 1) По номерам ЕГЭ/ОГЭ (exam_task_type) + мультивыбор тем этого номера + адаптивные уровни A/B/C
   * 2) По кодификатору ФИПИ (no_exam_task_type) со строгой синхронизацией по темам с цифрами
   * 3) По типу экзамена exam_type (ЕГЭ, ОГЭ, Другое)
   */
  /**
   * Единая сборка mongo-фильтра заданий банка по параметрам отбора (номер
   * ЕГЭ/ОГЭ, темы, уровень, кодификатор ФИПИ, тип ответа). Используется и
   * живым предпросмотром (searchTasks), и реальной генерацией варианта
   * (generateTestLink) — раньше генерация строила свой собственный, гораздо
   * более бедный фильтр, из-за чего вариант «по заданию №N» на деле собирался
   * из случайных заданий предмета, не совпадающих с тем, что показывал
   * предпросмотр.
   */
  private buildTaskMatch(dto: {
    subject?: string;
    exam_type?: string;
    exam_task_type?: string;
    no_exam_task_type?: boolean;
    level?: string;
    answer_type?: string;
    theme?: string;
    themes?: string | string[];
    q?: string;
  }): Record<string, any> {
    const match: Record<string, any> = {};
    andFilter(match, notDeletedFilter());

    if (dto.subject) {
      match.subject = dto.subject;
    }

    if (dto.exam_type && dto.exam_type !== 'all') {
      if (dto.exam_type === 'ЕГЭ') {
        andFilter(match, {
          $or: [
            { exam_type: 'ЕГЭ' },
            { exam_type: null },
            { exam_type: { $exists: false } },
          ],
        });
      } else {
        match.exam_type = dto.exam_type;
      }
    }

    if (dto.no_exam_task_type) {
      match.exam_task_type = { $in: [null, '', undefined] };
      // Строго только темы с цифрами раздела (1.1, 2.3 и т.д.)
      match.theme = { $nin: ['', null], $regex: /\d+/ };
    } else if (dto.exam_task_type && dto.exam_task_type !== 'all') {
      const examNumCond = [
        { exam_task_type: dto.exam_task_type },
        { topic_ids: dto.exam_task_type },
        { topic_ids: { $regex: `^${dto.exam_task_type}(\\.|$)` } },
      ];
      if (match.$or) {
        match.$and = [{ $or: match.$or }, { $or: examNumCond }];
        delete match.$or;
      } else if (match.$and) {
        match.$and.push({ $or: examNumCond });
      } else {
        match.$or = examNumCond;
      }
    }

    if (dto.level && dto.level !== 'all') {
      const targetLvl = dto.level.toUpperCase();
      const ruLvl = targetLvl === 'A' ? 'А' : targetLvl === 'B' ? 'В' : targetLvl === 'C' ? 'С' : targetLvl;
      const levelCond = [
        { level: targetLvl },
        { level: ruLvl },
      ];
      if (match.$and) {
        match.$and.push({ $or: levelCond });
      } else if (match.$or) {
        match.$and = [{ $or: match.$or }, { $or: levelCond }];
        delete match.$or;
      } else {
        match.$or = levelCond;
      }
    }

    if (dto.answer_type && dto.answer_type.trim()) {
      match.answer_type = dto.answer_type.trim();
    }

    // Множественный выбор тем или одиночный выбор
    let selectedThemesList: string[] = [];
    if (dto.themes) {
      if (Array.isArray(dto.themes)) {
        selectedThemesList = dto.themes;
      } else if (typeof dto.themes === 'string') {
        selectedThemesList = dto.themes.split(',').map((s: string) => s.trim()).filter(Boolean);
      }
    } else if (dto.theme && dto.theme !== 'all') {
      selectedThemesList = [dto.theme];
    }

    selectedThemesList = selectedThemesList
      .filter((t) => t && t !== 'all')
      .map((t) => t.replace(/\s*\(\d+\)$/, '').trim())
      .filter(Boolean);

    if (selectedThemesList.length > 0) {
      const themeConditions = selectedThemesList.map((th) => ({
        $or: [
          { theme: th },
          { theme: { $regex: new RegExp(`^${th.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') } },
          { topic_ids: th },
        ],
      }));

      const combinedThemeCond = { $or: themeConditions.flatMap((tc) => tc.$or) };

      if (match.$and) {
        match.$and.push(combinedThemeCond);
      } else if (match.$or) {
        match.$and = [{ $or: match.$or }, combinedThemeCond];
        delete match.$or;
      } else {
        match.$and = [combinedThemeCond];
      }
    }

    if (dto.q && dto.q.trim()) {
      const q = dto.q.trim();
      const textMatch = [
        { condition: { $regex: q, $options: 'i' } },
        { _id: { $regex: q, $options: 'i' } },
        { guid: { $regex: q, $options: 'i' } },
        { theme: { $regex: q, $options: 'i' } },
      ];

      if (match.$and) {
        match.$and.push({ $or: textMatch });
      } else if (match.$or) {
        match.$and = [{ $or: match.$or }, { $or: textMatch }];
        delete match.$or;
      } else {
        match.$or = textMatch;
      }
    }

    return match;
  }

  async searchTasks(dto: SearchTasksDto) {
    const match = this.buildTaskMatch(dto);

    const limit = Math.max(1, Math.min(500, Number(dto.limit) || 30));
    const skip = Math.max(0, Number(dto.skip) || 0);

    const [total, rawTasks] = await Promise.all([
      this.taskModel.countDocuments(match).exec(),
      this.taskModel
        .find(match)
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
    ]);

    // Натуральная сортировка тем (1.1, 1.2, 1.10, 2.1...)
    const naturalThemeSort = (a: string, b: string): number => {
      const matchA = (a || '').match(/^(\d+(?:\.\d+)*)/);
      const matchB = (b || '').match(/^(\d+(?:\.\d+)*)/);
      if (matchA && matchB) {
        const partsA = matchA[1].split('.').map(Number);
        const partsB = matchB[1].split('.').map(Number);
        for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
          const numA = partsA[i] ?? -1;
          const numB = partsB[i] ?? -1;
          if (numA !== numB) return numA - numB;
        }
      }
      return (a || '').localeCompare(b || '', 'ru', { numeric: true });
    };

    // Проверяем, есть ли уровни A, B или C в ID для текущего номера задания
    let hasLevelVariants = false;
    let availableThemes: string[] = [];

    if (dto.exam_task_type && dto.exam_task_type !== 'all') {
      const examMatch: Record<string, any> = {
        subject: dto.subject || 'Математика',
        $or: [
          { exam_task_type: dto.exam_task_type },
          { topic_ids: dto.exam_task_type },
          { topic_ids: { $regex: `^${dto.exam_task_type}(\\.|$)` } },
        ],
      };
      andFilter(examMatch, notDeletedFilter());

      if (dto.exam_type && dto.exam_type !== 'all') {
        if (dto.exam_type === 'ЕГЭ') {
          andFilter(examMatch, { $or: [{ exam_type: 'ЕГЭ' }, { exam_type: null }, { exam_type: { $exists: false } }] });
        } else {
          examMatch.exam_type = dto.exam_type;
        }
      }

      const [levelCheck, themeAggregation] = await Promise.all([
        this.taskModel.findOne({
          ...examMatch,
          level: { $in: ['A', 'B', 'C', 'А', 'В', 'С'] },
        }).lean().exec(),
        this.taskModel.aggregate([
          { $match: examMatch },
          { $match: { theme: { $nin: ['', null] } } },
          { $group: { _id: '$theme', count: { $sum: 1 } } },
        ]).exec(),
      ]);

      hasLevelVariants = !!levelCheck;
      availableThemes = themeAggregation
        .filter((ta) => ta._id && typeof ta._id === 'string' && ta._id.trim().length > 0)
        .map((ta) => `${ta._id} (${ta.count})`)
        .sort(naturalThemeSort);
    } else if (dto.no_exam_task_type) {
      // Сценарий по кодификатору ФИПИ: только темы с цифрами раздела
      const fipiMatch: Record<string, any> = {
        subject: dto.subject || 'Математика',
        $or: [
          { exam_task_type: null },
          { exam_task_type: '' },
          { exam_task_type: { $exists: false } },
        ],
      };
      andFilter(fipiMatch, notDeletedFilter());
      if (dto.exam_type && dto.exam_type !== 'all') {
        if (dto.exam_type === 'ЕГЭ') {
          andFilter(fipiMatch, { $or: [{ exam_type: 'ЕГЭ' }, { exam_type: null }, { exam_type: { $exists: false } }] });
        } else {
          fipiMatch.exam_type = dto.exam_type;
        }
      }
      const fipiAggregation = await this.taskModel.aggregate([
        { $match: fipiMatch },
        { $match: { theme: { $nin: ['', null], $regex: /\d+/ } } },
        { $group: { _id: '$theme', count: { $sum: 1 } } },
      ]).exec();

      availableThemes = fipiAggregation
        .filter((ta) => ta._id && typeof ta._id === 'string' && ta._id.trim().length > 0)
        .map((ta) => `${ta._id} (${ta.count})`)
        .sort(naturalThemeSort);
    }

    // Подгружаем названия тем
    const allTopicIds = Array.from(new Set(rawTasks.flatMap((t) => t.topic_ids || [])));
    const topics = await this.topicModel.find({ _id: { $in: allTopicIds } }).lean().exec();
    const topicsMap = new Map<string, (typeof topics)[number]>(topics.map((t) => [t._id, t]));

    const tasks = rawTasks.map((t) => {
      const taskTopics = (t.topic_ids || []).map((id) => {
        const found = topicsMap.get(id);
        return {
          id,
          title: found?.title || id,
          order: found?.order ?? 0,
        };
      });

      const { answer: formattedAnswer, answers: formattedAnswers } = formatCompositeAnswer(t.answers, t.answer);
      const rawAnswer = (formattedAnswer || '').trim();
      const hasAnswer = rawAnswer.length > 0 || (Array.isArray(formattedAnswers) && formattedAnswers.length > 0);

      // Уровень сложности строго A, B, C (для '0' или отсутствующего -> null)
      let level: string | null = null;
      if (t.level && typeof t.level === 'string') {
        const clean = t.level.trim().toUpperCase();
        if (['A', 'B', 'C', 'А', 'В', 'С'].includes(clean)) {
          level = clean === 'А' ? 'A' : clean === 'В' ? 'B' : clean === 'С' ? 'C' : clean;
        }
      }

      return {
        _id: t._id,
        guid: t.guid,
        condition: t.condition,
        condition_images: t.condition_images || [],
        answer_type: t.answer_type,
        answer: formattedAnswer,
        answers: formattedAnswers,
        answer_files: t.answer_files || [],
        solution: t.solution || null,
        solution_images: t.solution_images || [],
        is_detailed_answer: t.is_detailed_answer ?? (t.answer_type === 'Развернутый ответ'),
        verified_answer: t.verified_answer ?? t.answer_verified ?? false,
        subject: t.subject,
        source: t.source,
        exam_task_type: t.exam_task_type || (t.topic_ids?.[0] ? String(t.topic_ids[0]).split('.')[0] : '1'),
        theme: t.theme || taskTopics[0]?.title || 'Общая тема',
        level,
        points: t.points || (t.answer_type === 'Развернутый ответ' ? 2 : 1),
        options: t.options || [],
        topics: taskTopics,
        checkable: hasAnswer,
        answer_hash: hasAnswer ? sha256(normalize(rawAnswer || 'answer')) : null,
      };
    });

    return {
      total,
      tasks,
      limit,
      skip,
      hasLevelVariants,
      availableThemes,
    };
  }

  /**
   * Собрать официальный полный пробник — по 1 заданию на каждый реальный
   * номер (exam_task_type) из банка этого предмета и типа экзамена. Раньше
   * номера были жёстко зашиты как 1–19 (структура ЕГЭ по математике) и для
   * предметов с другим числом заданий — русский язык, обществознание и т.д. —
   * пробник либо обрывался раньше времени, либо просто не находил задания под
   * несуществующие номера. 235 минут — общий лимит на весь вариант независимо
   * от числа заданий.
   *
   * examType раньше не принимался вовсе — метод всегда собирал ЕГЭ, даже если
   * на экране был выбран ОГЭ. Матч по номеру строился вручную и без фильтра по
   * exam_type — на предметах, где один и тот же exam_task_type существует и в
   * ЕГЭ, и в ОГЭ (простые числа 1, 2, 3…), задание в пробник могло попасть не
   * из того экзамена. Теперь используется общий buildTaskMatch (тот же, что и
   * searchTasks/generateTestLink), который фильтрует по exam_type правильно.
   */
  async generateMockExam(subject = 'Математика', userId?: string, title?: string, examType = 'ЕГЭ') {
    // «Д1…Д32» — легаси-набор, не номера официального экзамена: в пробник не берём.
    const examNumbers = (await this.getExamTaskTypes(subject, examType)).filter(
      (n) => !/^Д/i.test(String(n).trim()),
    );
    if (examNumbers.length === 0) {
      throw new BadRequestException(`В банке нет заданий ${examType} по предмету «${subject}»`);
    }
    const selectedTasks: any[] = [];

    for (const num of examNumbers) {
      const match = this.buildTaskMatch({ subject, exam_type: examType, exam_task_type: num });

      const sample = await this.taskModel.aggregate([
        { $match: match },
        { $sample: { size: 1 } },
      ]).exec();

      if (sample && sample.length > 0) {
        const t = sample[0];
        const rawAnswer = (t.answer ?? '').trim();
        const hasAnswer = rawAnswer.length > 0 || (Array.isArray(t.answers) && t.answers.length > 0);

        selectedTasks.push({
          _id: t._id,
          guid: t.guid,
          condition: t.condition,
          condition_images: t.condition_images || [],
          answer_type: t.answer_type,
          answer: t.answer || (t.answers?.[0]?.[0] ?? ''),
          answers: t.answers || (t.answer ? [[t.answer]] : []),
          answer_files: t.answer_files || [],
          solution: t.solution || null,
          solution_images: t.solution_images || [],
          is_detailed_answer: t.is_detailed_answer ?? (t.answer_type === 'Развернутый ответ'),
          verified_answer: t.verified_answer ?? t.answer_verified ?? false,
          subject: t.subject || subject,
          source: t.source || 'ФИПИ',
          exam_task_type: num,
          theme: t.theme || `Задание №${num}`,
          level: t.level || null,
          points: t.points || (Number(num) > 12 ? 2 : 1),
          options: t.options || [],
          checkable: hasAnswer,
          answer_hash: hasAnswer ? sha256(normalize(rawAnswer || 'answer')) : null,
        });
      }
    }

    if (selectedTasks.length === 0) {
      throw new BadRequestException('В банке заданий недостаточно вопросов для сборки пробника');
    }

    const testId = `t_${randomBytes(4).toString('hex')}`;
    const finalTitle = title?.trim() || `Пробный вариант ${examType} — ${subject}`;

    const snapshot = await this.testSnapshotModel.findOneAndUpdate(
      { testId },
      {
        testId,
        title: finalTitle,
        subject,
        createdBy: userId || null,
        settings: {
          timeLimitMinutes: examDurationMinutes(examType, subject), // как на настоящем экзамене
          shuffle: false,
          showAnswersImmediately: false,
        },
        tasks: selectedTasks,
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    return {
      success: true,
      testId: snapshot.testId,
      test_id: snapshot.testId,
      title: snapshot.title,
      tasksCount: snapshot.tasks.length,
      timeLimit: snapshot.settings?.timeLimitMinutes ?? examDurationMinutes(examType, subject),
      tasks: selectedTasks,
    };
  }

  /**
   * Импорт заданий в эталонном JSON-формате с 3-уровневой дедупликацией и Smart Enrich.
   */
  async importTasksJson(
    payload: any,
    defaultSubject = 'Математика',
    defaultSource = 'ФИПИ',
    defaultExamType = 'ЕГЭ',
  ) {
    let list: any[] = [];

    if (Array.isArray(payload)) {
      list = payload;
    } else if (payload && Array.isArray(payload.tasks)) {
      list = payload.tasks;
    } else if (payload && typeof payload === 'object') {
      list = [payload];
    }

    if (list.length === 0) {
      throw new BadRequestException('Передан пустой массив заданий для импорта');
    }

    return this.bankAdminService.importBatch({
      tasks: list,
      defaultSubject,
      defaultSource,
      defaultExamType,
      dryRun: false,
      mergePolicy: 'smart_enrich',
      batchLabel: 'v1/bank/import',
    });
  }

  /**
   * Сохранение варианта теста из Конструктора (v1).
   */
  async saveV1Test(dto: CreateV1TestDto, userId?: string) {
    const testId = dto.test_id || dto.testId || `t_${randomBytes(4).toString('hex')}`;
    const courseId = dto.course_id || dto.courseId || null;
    const lessonId = dto.lesson_id || dto.lessonId || null;

    const settings = {
      timeLimitMinutes: dto.settings?.time_limit_minutes ?? dto.settings?.timeLimitMinutes ?? 30,
      shuffle: dto.settings?.shuffle ?? true,
      showAnswersImmediately: dto.settings?.showAnswersImmediately ?? false,
    };

    const snapshot = await this.testSnapshotModel.findOneAndUpdate(
      { testId },
      {
        testId,
        title: dto.title.trim() || 'Вариант теста',
        subject: dto.subject || (dto.tasks[0]?.subject ?? null),
        courseId,
        lessonId,
        createdBy: userId || null,
        settings,
        tasks: dto.tasks,
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    return {
      success: true,
      test_id: snapshot.testId,
      testId: snapshot.testId,
      title: snapshot.title,
      course_id: snapshot.courseId,
      lesson_id: snapshot.lessonId,
      tasks_count: snapshot.tasks.length,
      settings: snapshot.settings,
    };
  }

  /**
   * Сохранение результата прохождения попытки теста (v1).
   */
  async saveTestAttempt(testId: string, dto: SubmitAttemptV1Dto, userId?: string) {
    // Автор попытки - только тот, кто вошёл (из токена). Поля user_id/userId
    // в теле запроса больше не учитываются: адрес публичный, и раньше любой
    // без входа мог записать результат на чужого ученика, подставив его id.
    const effectiveUserId = userId || null;
    const courseId = dto.course_id || dto.courseId || null;
    const lessonId = dto.lesson_id || dto.lessonId || null;

    const snapshot = await this.testSnapshotModel.findOne({ testId }).lean().exec();
    if (!snapshot) {
      throw new NotFoundException(`Тест ${testId} не найден`);
    }

    const tasksMap = new Map<string, any>((snapshot.tasks || []).map((t: any) => [String(t._id), t]));
    let score = 0;
    let maxScore = 0;
    // Развёрнутые ответы проверяет преподаватель: в автоматический балл они не
    // входят. Раньше их баллы шли в maxScore, и тест из одних развёрнутых
    // заданий (английский 37-42, вторая часть по математике) показывал 0%.
    let manualCount = 0;
    let manualMaxScore = 0;

    const answersList = (dto.answers || []) as any[];
    const results = answersList.map((ans: any) => {
      const taskId = String(ans.task_id || ans.taskId || '');
      const task = tasksMap.get(taskId);
      const points = task?.points ?? (task?.answer_type === 'Развернутый ответ' ? 2 : 1);

      if (!task) {
        maxScore += points;
        return {
          taskId: ans.task_id || ans.taskId,
          status: 'not_found' as CheckStatus,
          spentTimeSeconds: ans.spent_time_seconds || ans.spentTimeSeconds || 0,
        };
      }

      if (task.answer_type === 'Развернутый ответ' || task.is_detailed_answer) {
        manualCount += 1;
        manualMaxScore += points;
        return {
          taskId: ans.task_id || ans.taskId,
          status: 'manual' as CheckStatus,
          spentTimeSeconds: ans.spent_time_seconds || ans.spentTimeSeconds || 0,
          solution: task.solution || null,
          solution_images: task.solution_images || [],
        };
      }

      maxScore += points;
      const expected = (task.answer || (task.answers?.[0]?.[0] ?? '')).trim();
      if (!expected) {
        return {
          taskId: ans.task_id || ans.taskId,
          status: 'unverifiable' as CheckStatus,
          spentTimeSeconds: ans.spent_time_seconds || ans.spentTimeSeconds || 0,
          solution: task.solution || null,
          solution_images: task.solution_images || [],
        };
      }

      // Частичный балл по правилам ФИПИ (см. answer-grading.ts): в статусе
      // частично верный ответ остаётся «incorrect», заработанное — в earned.
      const grade = gradeShortAnswer(ans.answer ?? '', { ...task, points });
      score += grade.earned;

      return {
        taskId: ans.task_id || ans.taskId,
        status: (grade.correct ? 'correct' : 'incorrect') as CheckStatus,
        earned: grade.earned,
        expected,
        solution: task.solution || null,
        solution_images: task.solution_images || [],
        spentTimeSeconds: ans.spent_time_seconds || ans.spentTimeSeconds || 0,
      };
    });

    const percentage = maxScore > 0 ? Math.round((score / maxScore) * 100) : 0;

    const attempt = await this.testAttemptModel.create({
      testId,
      userId: effectiveUserId,
      courseId,
      lessonId,
      studentName: dto.student_name || dto.studentName || null,
      answers: dto.answers,
      score,
      maxScore,
      percentage,
      manualCount,
      manualMaxScore,
      spentTimeSeconds: dto.spent_time_seconds || dto.spentTimeSeconds || 0,
      completedAt: new Date(),
    });

    return {
      success: true,
      attemptId: attempt._id,
      score,
      maxScore,
      percentage,
      manualCount,
      manualMaxScore,
      spentTimeSeconds: attempt.spentTimeSeconds,
      results,
    };
  }

  /**
   * Получение публичного манифеста теста по ID.
   */
  async getPublicTest(testId: string) {
    const snapshot = await this.testSnapshotModel.findOne({ testId }).lean().exec();
    if (!snapshot) {
      throw new NotFoundException(`Тест ${testId} не найден`);
    }

    // Вариант с таймером - режим экзамена: подсказки «Показать решение» в нём
    // нет, ответы и разбор ученик получает только после сдачи (их возвращает
    // /submit). Раньше они всё равно приходили в браузер вместе с условиями и
    // читались во вкладке Network. Варианты без таймера (режим «Нарешивание»,
    // квиз на Tilda) показывают решение по кнопке - там ответы остаются.
    const isExamMode = Number(snapshot.settings?.timeLimitMinutes ?? 0) > 0;

    const tasks = (snapshot.tasks || []).map((t) => {
      const rawAnswer = (t.answer || (t.answers?.[0]?.[0] ?? '')).trim();
      const hasAnswer = rawAnswer.length > 0;

      const task = {
        _id: t._id,
        guid: t.guid,
        condition: t.condition,
        condition_images: t.condition_images || [],
        answer_type: t.answer_type,
        answer: t.answer || (t.answers?.[0]?.[0] ?? ''),
        answers: t.answers || (t.answer ? [[t.answer]] : []),
        answer_files: t.answer_files || [],
        solution: t.solution || null,
        solution_images: t.solution_images || [],
        is_detailed_answer: t.is_detailed_answer ?? (t.answer_type === 'Развернутый ответ'),
        verified_answer: t.verified_answer ?? t.answer_verified ?? false,
        subject: t.subject,
        source: t.source,
        exam_task_type: t.exam_task_type,
        theme: t.theme,
        level: t.level || null,
        points: t.points || 1,
        options: t.options || [],
        topics: t.topics || [],
        checkable: hasAnswer,
        answer_hash: hasAnswer ? sha256(normalize(rawAnswer)) : null,
      };

      if (isExamMode) {
        task.answer = '';
        task.answers = [];
        task.solution = null;
        task.solution_images = [];
        task.answer_hash = null;
      }
      return task;
    });

    return {
      test_id: snapshot.testId,
      testId: snapshot.testId,
      title: snapshot.title,
      subject: snapshot.subject,
      course_id: snapshot.courseId,
      lesson_id: snapshot.lessonId,
      settings: snapshot.settings,
      tasks,
    };
  }

  /**
   * Сборка случайного варианта по параметрам или из конкретно выбранных задач (генератор ссылок).
   */
  async generateTestLink(dto: GenerateTestDto, userId?: string) {
    let tasks: any[] = [];

    if (dto.taskIds && dto.taskIds.length > 0) {
      const found = await this.taskModel.find({ _id: { $in: dto.taskIds } }).lean().exec();
      const map = new Map<string, any>(found.map((t: any) => [String(t._id), t]));
      tasks = dto.taskIds.map((id) => map.get(String(id))).filter(Boolean);
    } else {
      const count = dto.count ?? DEFAULT_COUNT;
      const match = this.buildTaskMatch({
        subject: dto.subject,
        exam_type: dto.examType,
        exam_task_type: dto.examTaskType,
        no_exam_task_type: dto.noExamTaskType,
        level: dto.level,
        answer_type: dto.answerType,
        themes: dto.themes,
      });

      if (dto.topicIds && dto.topicIds.length > 0) {
        match.topic_ids = { $in: dto.topicIds };
      }

      if (dto.requireAnswer) {
        match.answer = { $nin: ['', null] };
      }

      tasks = await this.taskModel.aggregate([
        { $match: match },
        { $sample: { size: count } },
      ]).exec();
    }

    if (tasks.length === 0) {
      throw new NotFoundException('Не найдено заданий, подходящих под указанные параметры');
    }

    const testId = `t_${randomBytes(4).toString('hex')}`;
    const title = dto.title?.trim() || `Вариант по теме «${dto.subject || 'Банк ФИПИ'}»`;

    const snapshotTasks = tasks.map((t) => {
      const rawAnswer = (t.answer ?? '').trim();
      const hasAnswer = rawAnswer.length > 0 || (Array.isArray(t.answers) && t.answers.length > 0);

      return {
        _id: t._id,
        guid: t.guid,
        condition: t.condition,
        condition_images: t.condition_images || [],
        answer_type: t.answer_type,
        answer: t.answer || (t.answers?.[0]?.[0] ?? ''),
        answers: t.answers || (t.answer ? [[t.answer]] : []),
        answer_files: t.answer_files || [],
        solution: t.solution || null,
        solution_images: t.solution_images || [],
        is_detailed_answer: t.is_detailed_answer ?? (t.answer_type === 'Развернутый ответ'),
        verified_answer: t.verified_answer ?? t.answer_verified ?? false,
        subject: t.subject,
        source: t.source,
        exam_task_type: t.exam_task_type,
        theme: t.theme,
        level: t.level || null,
        points: t.points || 1,
        options: t.options || [],
        checkable: hasAnswer,
        answer_hash: hasAnswer ? sha256(normalize(rawAnswer || 'answer')) : null,
      };
    });

    const snapshot = await this.testSnapshotModel.create({
      testId,
      title,
      subject: dto.subject || null,
      createdBy: userId || null,
      settings: {
        timeLimitMinutes: dto.settings?.timeLimitMinutes ?? 30,
        shuffle: dto.settings?.shuffle ?? true,
        showAnswersImmediately: dto.settings?.showAnswersImmediately ?? false,
      },
      tasks: snapshotTasks,
    });

    return {
      testId: snapshot.testId,
      title: snapshot.title,
      tasksCount: snapshot.tasks.length,
      settings: snapshot.settings,
    };
  }

  /**
   * «Мои варианты» — только свои.
   *
   * Раньше здесь стояло `$or: [{createdBy: userId}, {createdBy: null}]`, и в
   * список подмешивались все бесхозные снапшоты школы (их пять сотен, с чужих
   * предметов): свежезаведённый учитель русского открывал свои варианты и
   * видел полсотни вариантов по химии, которых не создавал.
   *
   * Поиск собирается через $and, а не вторым $or в том же объекте: второй
   * $or перезаписывал первый — в поиске фильтр владельца терялся молча.
   */
  async listUserSnapshots(userId?: string, query?: { subject?: string; search?: string; onlyPinned?: boolean }) {
    const filter: Record<string, unknown> = {};

    if (userId) {
      filter.createdBy = userId;
    }

    if (query?.subject) {
      filter.subject = query.subject;
    }

    if (query?.onlyPinned) {
      filter.isPinned = true;
    }

    if (query?.search?.trim()) {
      const q = query.search.trim();
      filter.$and = [
        {
          $or: [
            { title: { $regex: q, $options: 'i' } },
            { testId: { $regex: q, $options: 'i' } },
          ],
        },
      ];
    }

    const snapshots = await this.testSnapshotModel
      .find(filter)
      .sort({ isPinned: -1, createdAt: -1 })
      .limit(50)
      .lean()
      .exec();

    return snapshots.map((s) => ({
      testId: s.testId,
      title: s.title,
      subject: s.subject,
      tasksCount: (s.tasks || []).length,
      settings: s.settings,
      isPinned: s.isPinned ?? false,
      createdAt: (s as any).createdAt,
      topics: Array.from(
        new Set(
          (s.tasks || [])
            .map((t) => t.theme)
            .filter(Boolean),
        ),
      ).map((theme, i) => ({ id: `tp_${i}`, title: theme as string })),
    }));
  }

  async togglePinSnapshot(testId: string, userId?: string, isAdmin = false) {
    const snapshot = await this.testSnapshotModel.findOne({ testId }).exec();
    if (!snapshot) throw new NotFoundException('Снимок теста не найден');

    // Свой вариант - автору, чужой и вариант без автора - только админу
    if (!isAdmin && (!snapshot.createdBy || snapshot.createdBy !== userId)) {
      throw new ForbiddenException('Нет прав на изменение этого теста');
    }

    snapshot.isPinned = !snapshot.isPinned;
    await snapshot.save();
    return { testId: snapshot.testId, isPinned: snapshot.isPinned };
  }

  /**
   * Удаление своего варианта — но не когда он прикреплён к домашнему заданию.
   *
   * Снапшот — единственный источник и условий (проходит ученик), и эталонов
   * (строится разбор уже сданной попытки, см. getAttemptReview). Удали его —
   * ДЗ, ссылающееся на этот testId, осталось бы с названием, но без самого
   * теста: непройденное стало бы непроходимым (плеер отдаёт 404), а уже
   * пройденное потеряло бы разбор насовсем. Проще запретить удаление, чем
   * потом объяснять пропажу.
   */
  async deleteSnapshot(testId: string, userId?: string, isAdmin = false) {
    const snapshot = await this.testSnapshotModel.findOne({ testId }).exec();
    if (!snapshot) throw new NotFoundException('Снимок теста не найден');

    // Раньше вариант без автора (createdBy пустой) мог удалить любой вошедший,
    // включая ученика. Теперь: свой - автору, чужой и без автора - только админу.
    if (!isAdmin && (!snapshot.createdBy || snapshot.createdBy !== userId)) {
      throw new ForbiddenException('Нет прав на удаление этого теста');
    }

    const attachedHomework = await this.homeworkModel
      .countDocuments({ snapshotId: testId })
      .exec();
    if (attachedHomework > 0) {
      throw new BadRequestException(
        `Вариант прикреплён к домашнему заданию (${attachedHomework} шт.) — удалить нельзя, пока он там используется. Сначала уберите его из задания или удалите само задание.`,
      );
    }

    await this.testSnapshotModel.deleteOne({ testId }).exec();
    return { success: true, testId };
  }

  async getSnapshotDetails(testId: string) {
    const snapshot = await this.testSnapshotModel.findOne({ testId }).lean().exec();
    if (!snapshot) throw new NotFoundException(`Снимок теста ${testId} не найден`);

    const topics = Array.from(
      new Set(
        (snapshot.tasks || [])
          .map((t) => t.theme)
          .filter(Boolean),
      ),
    ).map((theme, i) => ({ id: `tp_${i}`, title: theme as string }));

    return {
      testId: snapshot.testId,
      title: snapshot.title,
      subject: snapshot.subject,
      tasksCount: (snapshot.tasks || []).length,
      settings: snapshot.settings,
      topics,
      createdAt: (snapshot as any).createdAt,
    };
  }

  async checkSnapshotAnswers(testId: string, dto: SubmitSnapshotDto) {
    const snapshot = await this.testSnapshotModel.findOne({ testId }).lean().exec();
    if (!snapshot) {
      throw new NotFoundException(`Снимок теста ${testId} не найден`);
    }

    const tasksMap = new Map((snapshot.tasks || []).map((t) => [t._id, t]));
    const results = dto.answers.map((a) => {
      const task = tasksMap.get(a.taskId);
      if (!task) return { taskId: a.taskId, status: 'not_found' as CheckStatus };

      if (task.answer_type === 'Развернутый ответ' || task.is_detailed_answer) {
        return {
          taskId: a.taskId,
          status: 'manual' as CheckStatus,
          solution: task.solution || null,
          solution_images: task.solution_images || [],
        };
      }

      const expected = (task.answer || (task.answers?.[0]?.[0] ?? '')).trim();
      if (expected === '') {
        return {
          taskId: a.taskId,
          status: 'unverifiable' as CheckStatus,
          solution: task.solution || null,
          solution_images: task.solution_images || [],
        };
      }

      const grade = gradeShortAnswer(a.response, task);
      return {
        taskId: a.taskId,
        status: (grade.correct ? 'correct' : 'incorrect') as CheckStatus,
        earned: grade.earned,
        expected,
        solution: task.solution || null,
        solution_images: task.solution_images || [],
      };
    });

    const tally = (s: CheckStatus) => results.filter((r) => r.status === s).length;
    const correct = tally('correct');
    const incorrect = tally('incorrect');

    return {
      test_id: snapshot.testId,
      title: snapshot.title,
      studentName: dto.studentName || null,
      spentTimeSeconds: dto.spentTimeSeconds ?? 0,
      results,
      summary: {
        total: results.length,
        correct,
        incorrect,
        unverifiable: tally('unverifiable'),
        manual: tally('manual'),
        notFound: tally('not_found'),
        scored: correct + incorrect,
        score: correct,
        percentage: (correct + incorrect) > 0 ? Math.round((correct / (correct + incorrect)) * 100) : 0,
      },
    };
  }

  async checkAnswers(submitted: SubmittedAnswerDto[]) {
    const ids = submitted.map((a) => a.taskId);
    const tasks = await this.taskModel
      .find({ _id: { $in: ids } })
      .select('_id answer answers points subject condition answer_type solution solution_images')
      .lean()
      .exec();
    const byId = new Map(tasks.map((t) => [t._id as unknown as string, t]));

    const results = submitted.map((a) => {
      const task = byId.get(a.taskId);
      if (!task) return { taskId: a.taskId, status: 'not_found' as CheckStatus };

      if (task.answer_type === BankAnswerType.LONG) {
        return { taskId: a.taskId, status: 'manual' as CheckStatus };
      }

      const expected = (task.answer ?? '').trim();
      if (expected === '') {
        return { taskId: a.taskId, status: 'unverifiable' as CheckStatus };
      }

      const grade = gradeShortAnswer(a.response, task);
      return {
        taskId: a.taskId,
        status: (grade.correct ? 'correct' : 'incorrect') as CheckStatus,
        earned: grade.earned,
        expected,
        ...(task.solution ? { solution: task.solution } : {}),
      };
    });

    const tally = (s: CheckStatus) => results.filter((r) => r.status === s).length;
    const correct = tally('correct');
    const incorrect = tally('incorrect');

    return {
      results,
      summary: {
        total: results.length,
        correct,
        incorrect,
        unverifiable: tally('unverifiable'),
        manual: tally('manual'),
        notFound: tally('not_found'),
        scored: correct + incorrect,
        score: correct,
      },
    };
  }

  async listMySnapshots(userId?: string, query?: { subject?: string; search?: string; onlyPinned?: boolean }) {
    return this.listUserSnapshots(userId, query);
  }

  /**
   * Разбор одной попытки по варианту из тренажёра: что было в задании, что
   * ответил ученик и что считается верным.
   *
   * Своё, отдельное от разбора попыток курсовых тестов (AttemptsService):
   * у банка свой формат заданий (условие строкой, ответ строкой, проверка
   * сравнением) и своя коллекция попыток. Сшиваем ответы попытки с заданиями
   * снапшота по taskId — снапшот неизменяем, поэтому задания те же, что
   * ученик и видел.
   */
  async getAttemptReview(attemptId: string) {
    const attempt = await this.testAttemptModel.findById(attemptId).lean().exec();
    if (!attempt) throw new NotFoundException('Попытка не найдена');

    const snapshot = await this.testSnapshotModel.findOne({ testId: attempt.testId }).lean().exec();

    const answerOf = new Map(
      (attempt.answers ?? []).map((a: any) => [String(a.taskId ?? a.task_id ?? ''), a.answer ?? null]),
    );
    // Вложения ученика к развёрнутому ответу: фото тетради, документ, запись голоса
    const filesOf = new Map<string, string[]>(
      (attempt.answers ?? []).map((a: any) => [
        String(a.taskId ?? a.task_id ?? ''),
        (Array.isArray(a.attached_files) ? a.attached_files : []).filter((f: unknown): f is string => typeof f === 'string' && f.length > 0),
      ]),
    );

    const tasks = (snapshot?.tasks ?? []).map((t: any, i: number) => {
      const expected = String(t.answer || t.answers?.[0]?.[0] || '').trim();
      const given = answerOf.get(String(t._id));
      const isDetailed = t.is_detailed_answer ?? t.answer_type === 'Развернутый ответ';
      const answered = given !== null && given !== undefined && String(given).trim() !== '';
      const grade = !isDetailed && expected && answered ? gradeShortAnswer(String(given), t) : null;

      return {
        index: i + 1,
        taskId: String(t._id),
        condition: t.condition ?? '',
        conditionImages: t.condition_images ?? [],
        answerType: t.answer_type ?? null,
        theme: t.theme ?? null,
        points: t.points ?? 1,
        given: answered ? String(given) : null,
        files: filesOf.get(String(t._id)) ?? [],
        expected: isDetailed ? null : expected || null,
        solution: t.solution ?? null,
        // «manual» — развёрнутый ответ, машинной проверки нет; «unverifiable» —
        // в банке у задания нет эталона, засчитать нечем.
        status: isDetailed
          ? ('manual' as const)
          : !expected
            ? ('unverifiable' as const)
            : !answered
              ? ('skipped' as const)
              : grade?.correct
                ? ('correct' as const)
                : ('incorrect' as const),
        earned: grade ? grade.earned : 0,
      };
    });

    return {
      attemptId: String(attempt._id),
      testId: attempt.testId,
      title: snapshot?.title ?? attempt.testId,
      subject: snapshot?.subject ?? null,
      userId: attempt.userId ?? null,
      studentName: attempt.studentName ?? null,
      score: attempt.score,
      maxScore: attempt.maxScore,
      percentage: attempt.percentage,
      manualCount: attempt.manualCount ?? 0,
      spentTimeSeconds: attempt.spentTimeSeconds,
      submittedAt: attempt.completedAt ?? attempt.createdAt,
      tasks,
    };
  }

  async createTestSnapshot(dto: any, userId?: string) {
    return this.generateTestLink(dto, userId);
  }

  async getSnapshotById(testId: string) {
    return this.getPublicTest(testId);
  }

  async submitSnapshot(testId: string, dto: SubmitSnapshotDto) {
    return this.checkSnapshotAnswers(testId, dto);
  }

  async generateTest(dto: GenerateTestDto) {
    return this.generateTestLink(dto);
  }
}
