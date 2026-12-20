import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { refMatch } from '../../common/ref-match';
import { Course, CourseDocument } from '../../schemas/course.schema';
import { Topic, TopicDocument } from '../../schemas/topic.schema';
import { Lesson, LessonDocument } from '../../schemas/lesson.schema';
import { Subject } from '../../schemas/subject.enum';
import { UserDocument, UserRole } from '../../schemas/user.schema';

/** Сколько тем верхнего уровня открыто демо-ученику в выбранном им курсе, если для курса нет своей настройки ниже */
const DEMO_TOPIC_TAKE = 2;

/**
 * Индивидуальный демо-охват для конкретных курсов — подобран руками под
 * содержание каждого курса, а не универсальным «первые N тем»: у
 * обществознания, например, первые темы верхнего уровня — это «Общее» и
 * «Шпаргалки», а не содержательный раздел, и правило «первые 2» отдало бы
 * демо-ученику пустышку вместо демонстрации курса.
 *
 * topLevelTopicIds — темы верхнего уровня, открываются целиком вместе со
 * всеми своими подтемами (как и в общем правиле).
 * extraSubtopicIds — точечно добавленные подтемы без родителя и соседних
 * подтем того же раздела (обществознание: только «Тестовая часть» блока
 * экзамена, без «Открытой части» — иначе объём демо сравнялся бы с полным
 * доступом).
 * testsPerLesson — из каждого урока демо-ученику показываются только первые
 * N блоков-тестов; остальной контент урока (теория, вебинары) — без обрезки.
 * lessonAllowlist — точечное ограничение по конкретным урокам внутри
 * конкретной темы: если тема есть в этом словаре, из её уроков видны только
 * перечисленные (остальные — как будто их нет), а не все подряд. Нужно,
 * когда открывать хочется не всю тему целиком, а только часть уроков в ней
 * (обществознание: из 16 уроков «Задание N» тестовой части — только первые 5).
 */
interface DemoCourseRule {
  topLevelTopicIds: string[];
  /**
   * Точечный список подтем: если задан, берутся ТОЛЬКО эти подтемы
   * (а не все дочерние темы каждого topLevelTopicId).
   * Нужно, когда в разделе курса открываются 1-2 темы, а не весь раздел целиком.
   */
  subtopicIds?: string[];
  extraSubtopicIds?: string[];
  testsPerLesson: number;
  lessonAllowlist?: Record<string, string[]>;
}

const DEMO_COURSE_CONFIG: Record<string, DemoCourseRule> = {
  // Русский язык — подготовка к ЕГЭ: Задание 1-5, по 2 теста в уроке «Тренажёр»
  '6a7f708f74c43216d6b94676': {
    topLevelTopicIds: [
      '6a987f14f0d5649258b677f2',
      '6a987f14f0d5649258b677f3',
      '6a987f14f0d5649258b677f4',
      '6a987f14f0d5649258b677f5',
      '6a987f14f0d5649258b677f6',
    ],
    testsPerLesson: 2,
  },
  // Математика — подготовка к ЕГЭ: Задание 1-3, по 1 тесту на тему внутри подтемы «Тесты»
  '6a85b9b40859e38cac41120b': {
    topLevelTopicIds: [
      '6a85b9b40859e38cac41120f',
      '6a85b9b40859e38cac41121b',
      '6a85b9b40859e38cac411225',
    ],
    testsPerLesson: 1,
  },
  // Обществознание — подготовка к ЕГЭ: по 1-2 вводных темы из каждого
  // из 5 разделов + экзаменационный блок (тестовая часть: первые 5 заданий, по 1 тесту в уроке)
  '6a85c1fc5594564dd6f975cd': {
    topLevelTopicIds: [
      '6a98b17dff57354dbffb39b5', // 1. Человек и общество
      '6a98b17dff57354dbffb39b6', // 2. Экономика
      '6a98b17dff57354dbffb39b7', // 3. Социальные отношения
      '6a98b17dff57354dbffb39b8', // 4. Политика
      '6a98b17dff57354dbffb39b9', // 5. Право
      '6a98b17dff57354dbffb39ba', // Экзаменационный блок
    ],
    subtopicIds: [
      // 1. Человек и общество (2 темы)
      '6a95aa7acde662212646594c', // 1.1 Человек и общество — Общее
      '6a95aa7acde6622126465959', // 1.2 Мировоззрение, его роль в жизнедеятельности человека...
      // 2. Экономика (2 темы)
      '6a98a7314c29d89797d90f64', // 2.1 Экономика и экономическая наука
      '6a98a7314c29d89797d90f65', // 2.2 Экономические институты и собственность
      // 3. Социальные отношения (2 темы)
      '6a95aa7acde66221264659d3', // 3.1 Социальные общности, группы, их типы...
      '6a95aa7acde66221264659e4', // 3.3 Молодёжь как социальная группа...
      // 4. Политика (2 темы)
      '6a85d19ac4da89b6078d8ab3', // 4.1 Политическая власть и субъекты политики
      '6a85d19ac4da89b6078d8abe', // 4.2 Политическая система общества
      // 5. Право (2 темы)
      '6a85d2a2b96afa62fbc6adc3', // 5.1 Право как социальный институт
      '6a85d2a2b96afa62fbc6adca', // 5.2 Источники права
      // Экзаменационный блок (1 тема: Тестовая часть)
      '6a98b17dff57354dbffb39bb', // Тестовая часть (Задания 1–16)
    ],
    testsPerLesson: 1,
    lessonAllowlist: {
      '6a98b17dff57354dbffb39bb': [
        '6a98b17dff57354dbffb39bd', // Задание 1
        '6a98b17dff57354dbffb39be', // Задание 2
        '6a98b17dff57354dbffb39bf', // Задание 3
        '6a98b17dff57354dbffb39c0', // Задание 4
        '6a98b17dff57354dbffb39c1', // Задание 5
      ],
    },
  },

  // Химия — ЕГЭ: общая химия, задания 1-4. Теория каждого задания (PDF) и
  // «Тренажёр» (подтема третьего уровня, поэтому его id — в extraSubtopicIds),
  // по 1 тесту в уроке
  '6a9b75e9f1bd1fdc91c6016c': {
    topLevelTopicIds: ['6a9b75e9f1bd1fdc91c60175'], // Общая химия
    subtopicIds: [
      '6a9c3bb6e8860eb41a6e167f', // Задание №1. Строение атома
      '6a9c3bb6e8860eb41a6e1683', // Задание №2. Закономерности изменения свойств элементов
      '6a9c3bb6e8860eb41a6e1688', // Задание №3. Электроотрицательность, степень окисления
      '6a9c3bb6e8860eb41a6e168d', // Задание №4. Химические связи, кристаллические решётки
    ],
    extraSubtopicIds: [
      '6a9c422688fe473af5c6f14c', // Тренажёр №1
      '6a9c422688fe473af5c6f14d', // Тренажёр №2
      '6a9c422688fe473af5c6f14e', // Тренажёр №3
      '6a9c422688fe473af5c6f14f', // Тренажёр №4
    ],
    testsPerLesson: 1,
  },

  // Химия — ОГЭ: карта курса, первые три урока «Основ химии с нуля» и первый
  // блок тренажёра (задания 1-7), по 1 тесту в уроке
  '096724af1c7c3c47cf55078b': {
    topLevelTopicIds: [
      '13e370bf82b71cf9fe07b31f', // Карта курса и путь к баллам
      'a9516c044fc141b4479fcfd8', // Основы химии с нуля
      '1265d91983b679f3d70005e9', // Тренажёр: тесты по заданиям
    ],
    subtopicIds: [
      'c8c59f7c032fbed9460302fa', // Вещества и строение атома: задания 1-7
    ],
    testsPerLesson: 1,
    lessonAllowlist: {
      'a9516c044fc141b4479fcfd8': [
        '105d29c6f9c7ab9fd6c2d833', // О1. Математика для химии
        '715784497f2b2e4f470f7d90', // О2. Язык химии
        'a0a9d6c5603ab3d9476e319c', // О3. Вещества и смеси
      ],
    },
  },

  // Русский язык — ОГЭ: задания 1-5, по 2 теста в уроке
  '6a85c100de823bcaecbf3bb5': {
    topLevelTopicIds: [
      '6ab18c83f24f7f4b57ed177c', // Задание 1
      '6a85c100de823bcaecbf3bbd', // Задание 2
      '6a85c100de823bcaecbf3bc0', // Задание 3
      '6a85c100de823bcaecbf3bc7', // Задание 4
      '6a85c100de823bcaecbf3bca', // Задание 5
    ],
    testsPerLesson: 2,
  },

  // Математика — ОГЭ: задания 1-3, по 1 тесту в уроке
  '6a85c16519f9586cef85731e': {
    topLevelTopicIds: [
      '6aa98fd5636ca59dd515d183', // Задание 1
      '6aa9900e636ca59dd515d20d', // Задание 2
      '6aa99010636ca59dd515d27a', // Задание 3
    ],
    testsPerLesson: 1,
  },

  // Литература — ОГЭ: «Старт» целиком и первые три урока теории, по 1 тесту в уроке
  'f8113189c14756b73d642807': {
    topLevelTopicIds: [
      '11ab5819c6e31d737bc55166', // Старт: экзамен, критерии, стратегия
      '0a1cd49dc4934e8a9ea02840', // Теория литературы по кодификатору
    ],
    testsPerLesson: 1,
    lessonAllowlist: {
      '0a1cd49dc4934e8a9ea02840': [
        'e89f95d7f40a5c07f48e66d4', // 1.1 Роды и жанры
        '7be56ece5fba9b3be0274183', // 1.2 Тема, проблема, идея
        'd4cf797715a0e951ca9d1892', // 1.3 Сюжет, композиция, конфликт
      ],
    },
  },

  // Биология — ЕГЭ: карта курса и «Основы: с чего начать» (тестов в курсе нет)
  '6a95a5433af9cb72b33b4b1d': {
    topLevelTopicIds: [
      'c3ebb0691ee929b98104147c', // Карта курса и путь к баллам
      'e127405798fbf6b116a28340', // Основы: с чего начать
    ],
    testsPerLesson: 1,
  },

  // Биология — ОГЭ: карта курса, «Основы» и два вебинара (тестов в курсе нет)
  '6a85c4e257e6a0c6b90e9c46': {
    topLevelTopicIds: [
      'c97da1cd63ce586e2f2d6b8f', // Карта курса и путь к баллам
      '3aeca362568c3d47a119fd2a', // Основы: с чего начать
      '6a95c984bd935e504b407507', // Вебинары
    ],
    testsPerLesson: 1,
    lessonAllowlist: {
      '6a95c984bd935e504b407507': [
        '6a95c984bd935e504b407509', // Вебинар: тема 4.1
        '6a95c984bd935e504b40750b', // Вебинар: тема 4.2
      ],
    },
  },

  // Английский язык — ЕГЭ: «Начните здесь» целиком, первые четыре урока
  // «Английского с нуля» и первый словарь (тестов в курсе пока нет)
  '4153a699bd7cae382c920fb4': {
    topLevelTopicIds: [
      'ee1ba52595e13f17089f3893', // 1. Начните здесь: как устроен экзамен
      '44f5e053a3a99869d3aad9ae', // 2. Английский с нуля
      'f9e67eff4c0098d4025a9451', // 5. Слова по темам
    ],
    testsPerLesson: 1,
    lessonAllowlist: {
      '44f5e053a3a99869d3aad9ae': [
        '3f3e85058976c4ff20bcb165', // А1. Алфавит, звуки и правила чтения
        'edb1d37678fe16fc5ea30a8d', // А2. Знакомство, приветствия и вежливые фразы
        'e7e879a7742371a93ddc30c2', // А3. Глагол to be и личные местоимения
        '97076a120badc8f800d8f9f3', // А4. Существительные, a/an/the: основы
      ],
      'f9e67eff4c0098d4025a9451': [
        '5d56143b450cf895d9b16b91', // С1. Человек: семья, внешность, характер
      ],
    },
  },

  // История — ЕГЭ: «Общее» и первые четыре урока про Древнюю Русь (тестов в курсе нет)
  '6a85d0b3bcd6f27f203f9452': {
    topLevelTopicIds: [
      '6a85d0b3bcd6f27f203f9453', // Общее
      '6a85d0b3bcd6f27f203f945a', // Образование древнерусского государства IX-XIII в.
    ],
    testsPerLesson: 1,
    lessonAllowlist: {
      '6a85d0b3bcd6f27f203f945a': [
        '6a85d0b3bcd6f27f203f945c', // Восточные славяне
        '6a85d0b3bcd6f27f203f945e', // Конспект: Восточные славяне
        '6a85d0b3bcd6f27f203f9460', // Первые князья
        '6a85d0b3bcd6f27f203f9462', // Древнерусское государство
      ],
    },
  },
};

/**
 * Единая точка решения «может ли этот пользователь наполнять этот материал».
 *
 * Проверка живёт здесь, а не в CASL-правилах, потому что право зависит от
 * предмета курса, а тема и урок предмет не хранят: до него надо дойти по
 * ссылкам (урок → тема → курс). CASL умеет сверять условия только с уже
 * загруженным документом, поэтому такой обход всё равно пришлось бы писать —
 * лучше одним местом, чем размазанным по трём сервисам.
 */
@Injectable()
export class ContentAccessService {
  constructor(
    @InjectModel(Course.name) private courseModel: Model<CourseDocument>,
    @InjectModel(Topic.name) private topicModel: Model<TopicDocument>,
    @InjectModel(Lesson.name) private lessonModel: Model<LessonDocument>,
  ) {}

  teacherSubjects(user: UserDocument): Subject[] {
    return user.teacherProfile?.subjects ?? [];
  }

  /** Предметы, которые пользователь вправе наполнять. Для админа — все. */
  canAuthorSubject(user: UserDocument, subject: Subject): boolean {
    if (user.role === UserRole.ADMIN) return true;
    if (user.role !== UserRole.TEACHER) return false;
    return this.teacherSubjects(user).includes(subject);
  }

  assertSubject(user: UserDocument, subject: Subject): void {
    if (!this.canAuthorSubject(user, subject)) {
      throw new ForbiddenException(
        `Нет прав на наполнение материалов по предмету «${subject}». ` +
          'Предметы назначает администратор.',
      );
    }
  }

  async assertCourse(user: UserDocument, courseId: string): Promise<CourseDocument> {
    const course = await this.courseModel.findById(courseId).exec();
    if (!course) throw new NotFoundException('Курс не найден');
    this.assertSubject(user, course.subject);
    return course;
  }

  /**
   * Видно ли пользователю содержимое курса «на чтение».
   *
   * Это не то же самое, что assertCourse: тот отвечает на вопрос «вправе ли
   * наполнять». Читать опубликованный курс может любой вошедший, черновик —
   * только тот, кто его ведёт.
   */
  async isCourseVisible(user: UserDocument, courseId: string): Promise<boolean> {
    const course = await this.courseModel
      .findById(courseId)
      .select('subject isPublished')
      .lean()
      .exec();
    if (!course) return false;
    if (!course.isPublished) return this.canAuthorSubject(user, course.subject);
    // ученик «по предметам» видит только оплаченные курсы
    const paid = this.paidCourseScope(user);
    return !paid || paid.has(String(courseId));
  }

  /**
   * Та же проверка для списков тем и уроков курса.
   *
   * Нужна потому, что закрытой карточки курса оказалось мало: сам черновик
   * отдавал ученику 403, а его структура — нет. Списки тем и уроков ходят по
   * courseId и публикацию курса над ними не смотрели вовсе, так что черновик
   * читался в обход: темы, уроки и полный текст уроков внутри него.
   */
  async assertCourseVisible(user: UserDocument, courseId: string): Promise<void> {
    if (!(await this.isCourseVisible(user, courseId))) {
      throw new ForbiddenException('Курс ещё не опубликован');
    }
  }

  /**
   * Может ли ученик пользоваться тестами этого урока — те же условия, что
   * при открытии самого урока (LessonsService.findOne): урок и курс
   * опубликованы, тема и урок внутри демо-охвата. Тесты этого раньше не
   * проверяли: любой ученик, и демо тоже, мог получить и пройти тест любого
   * курса по его id.
   */
  async studentMayUseLesson(user: UserDocument, lessonId: unknown): Promise<boolean> {
    if (!lessonId) return false;
    const lesson = await this.lessonModel.findById(lessonId as string).select('topicId isPublished').lean().exec();
    if (!lesson || !lesson.isPublished) return false;
    const topic = await this.topicModel.findById(lesson.topicId).select('courseId').lean().exec();
    if (!topic) return false;
    const courseId = String(topic.courseId);
    if (!(await this.isCourseVisible(user, courseId))) return false;
    const scope = await this.demoScopeIfNeeded(user, courseId);
    if (scope && !scope.has(String(lesson.topicId))) return false;
    const allowlist = this.demoLessonAllowlist(user, courseId, String(lesson.topicId));
    if (allowlist && !allowlist.has(String(lesson._id))) return false;
    return true;
  }

  async assertTopic(user: UserDocument, topicId: string): Promise<TopicDocument> {
    const topic = await this.topicModel.findById(topicId).exec();
    if (!topic) throw new NotFoundException('Тема не найдена');
    await this.assertCourse(user, topic.courseId.toString());
    return topic;
  }

  async assertLesson(user: UserDocument, lessonId: string): Promise<LessonDocument> {
    const lesson = await this.lessonModel.findById(lessonId).exec();
    if (!lesson) throw new NotFoundException('Урок не найден');
    await this.assertTopic(user, lesson.topicId.toString());
    return lesson;
  }

  /**
   * Ограничение курсов для платного ученика «по предметам»
   * (isDemo=false, restrictToCourses=true): множество id оплаченных курсов
   * (может быть пустым — тогда не виден ни один). null — ограничения нет:
   * не ученик, демо (у него своя логика) или полный доступ. Отсутствующее
   * поле (старые аккаунты, lean()-чтение без дефолтов) = false.
   */
  paidCourseScope(user: Pick<UserDocument, 'role' | 'studentProfile'>): Set<string> | null {
    if (user.role !== UserRole.STUDENT) return null;
    const profile = user.studentProfile;
    if (!profile || profile.isDemo || profile.restrictToCourses !== true) return null;
    return new Set((profile.fullAccessCourseIds ?? []).map(String));
  }

  isDemoStudent(user: UserDocument): boolean {
    return user.role === UserRole.STUDENT && !!user.studentProfile?.isDemo;
  }

  /**
   * Просрочен ли демо-доступ. Если дата истечения задана и уже прошла —
   * ученик теряет доступ к материалам (не может смотреть уроки).
   * Старые аккаунты без demoExpiresAt не затрагиваются.
   */
  isDemoExpired(user: UserDocument): boolean {
    if (!this.isDemoStudent(user)) return false;
    const expiresAt = user.studentProfile?.demoExpiresAt;
    if (!expiresAt) return false; // бессрочный (старый аккаунт)
    return expiresAt.getTime() <= Date.now();
  }

  /**
   * Множество id тем, видимых демо-ученику внутри курса, к которому у него
   * есть демо-доступ: первые DEMO_TOPIC_TAKE тем верхнего уровня (в порядке
   * программы) вместе с их подтемами. «Первые N по порядку», а не жёстко
   * первая тема — иначе если ей окажется вводное «Предисловие» без единого
   * теста, демо-ученик тренажёра вообще не увидит.
   */
  private async demoTopicScope(courseId: string): Promise<Set<string>> {
    const config = DEMO_COURSE_CONFIG[courseId];

    let topLevelIds: string[];
    if (config) {
      topLevelIds = config.topLevelTopicIds;
    } else {
      const topLevel = await this.topicModel
        .find({ courseId: refMatch(courseId), parentId: null })
        .sort({ orderIndex: 1 })
        .select('_id')
        .limit(DEMO_TOPIC_TAKE)
        .lean()
        .exec();
      if (topLevel.length === 0) return new Set();
      topLevelIds = topLevel.map((t) => String(t._id));
    }

    let subIds: string[];
    if (config?.subtopicIds) {
      subIds = config.subtopicIds;
    } else {
      const subs = await this.topicModel
        .find({ parentId: refMatch(topLevelIds) })
        .select('_id')
        .lean()
        .exec();
      subIds = subs.map((s) => String(s._id));
    }

    return new Set([...topLevelIds, ...subIds, ...(config?.extraSubtopicIds ?? [])]);
  }

  /**
   * Сколько первых блоков-тестов показывать демо-ученику в уроке этого курса —
   * null означает «без ограничения» (полный доступ или курс без своей
   * настройки демо-охвата). Проверяется отдельно от demoScopeIfNeeded, потому
   * что решение принимается уже внутри видимой темы — на уровне блоков урока,
   * а не тем.
   */
  demoTestsPerLessonCap(user: UserDocument, courseId: string): number | null {
    if (!this.isDemoStudent(user)) return null;

    const granted = (user.studentProfile?.fullAccessCourseIds ?? []).map(String);
    if (granted.includes(courseId.toString())) return null;

    const chosen = (user.studentProfile?.demoCourseIds ?? []).map(String);
    if (!chosen.includes(courseId.toString())) return null;

    return DEMO_COURSE_CONFIG[courseId.toString()]?.testsPerLesson ?? null;
  }

  /**
   * Какие именно уроки темы видны демо-ученику — null означает «все уроки
   * темы, без ограничения». Нужно для тем, которые демо-ученику открыты не
   * целиком, а частично (см. lessonAllowlist в DEMO_COURSE_CONFIG).
   */
  demoLessonAllowlist(user: UserDocument, courseId: string, topicId: string): Set<string> | null {
    if (!this.isDemoStudent(user)) return null;

    const granted = (user.studentProfile?.fullAccessCourseIds ?? []).map(String);
    if (granted.includes(courseId.toString())) return null;

    const chosen = (user.studentProfile?.demoCourseIds ?? []).map(String);
    if (!chosen.includes(courseId.toString())) return null;

    const allowed = DEMO_COURSE_CONFIG[courseId.toString()]?.lessonAllowlist?.[topicId.toString()];
    return allowed ? new Set(allowed) : null;
  }

  /**
   * Ограничение по темам для демо-ученика — null означает «ограничений нет»
   * (полный аккаунт). Курс, который демо-ученик не выбирал, отдаёт пустое
   * множество: карточка курса в каталоге остаётся видна (это просто список
   * для выбора), а вот структура — уже нет.
   */
  async demoScopeIfNeeded(user: UserDocument, courseId: string): Promise<Set<string> | null> {
    if (!this.isDemoStudent(user)) return null;
    // Истекший демо-доступ: ученик ничего не видит, пока не свяжется с менеджером
    if (this.isDemoExpired(user)) return new Set();

    const granted = (user.studentProfile?.fullAccessCourseIds ?? []).map(String);
    if (granted.includes(courseId.toString())) return null;

    const chosen = (user.studentProfile?.demoCourseIds ?? []).map(String);
    if (!chosen.includes(courseId.toString())) return new Set();
    return this.demoTopicScope(courseId);
  }

  /**
   * Фильтр списка курсов под роль: админ видит всё, учитель — свои предметы,
   * ученик — только опубликованное.
   *
   * Демо-ученик — особый случай: пока курсы не выбраны, видит весь каталог
   * (список и есть форма выбора), а после выбора — только те до 4 курсов,
   * к которым сам открыл демо. Остальные из каталога пропадают целиком —
   * пустая карточка «выберите» после того, как выбор уже сделан, только
   * сбивала бы с толку.
   */
  courseFilterFor(user: UserDocument, subject?: Subject): Record<string, unknown> {
    if (user.role === UserRole.ADMIN) {
      return subject ? { subject } : {};
    }
    if (user.role === UserRole.TEACHER) {
      const mine = this.teacherSubjects(user);
      const scope = subject ? mine.filter((s) => s === subject) : mine;
      // пустой $in вернёт пусто — учитель без назначенных предметов не видит
      // чужих черновиков, и это верное поведение
      return { subject: { $in: scope } };
    }
    const base: Record<string, unknown> = subject ? { subject, isPublished: true } : { isPublished: true };
    const paid = this.paidCourseScope(user);
    if (paid) return { ...base, _id: { $in: [...paid] } };
    if (this.isDemoStudent(user)) {
      // Демо истекло — курс пропадает из каталога, ученик видит заглушку
      if (this.isDemoExpired(user)) return { ...base, _id: [] };
      // Полный доступ, выданный точечно по курсу (см. fullAccessCourseIds),
      // должен оставаться виден в каталоге и тогда, когда курс не входит в
      // изначальные до-4 демо-выбора — иначе выданный доступ находится некуда.
      const chosen = [
        ...(user.studentProfile?.demoCourseIds ?? []),
        ...(user.studentProfile?.fullAccessCourseIds ?? []),
      ];
      if (chosen.length > 0) return { ...base, _id: { $in: chosen } };
    }
    return base;
  }
}
