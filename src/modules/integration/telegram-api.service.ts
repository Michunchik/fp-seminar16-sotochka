import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Agent, fetch as undiciFetch } from 'undici';

/**
 * Соединение до Railway, где живёт мини-приложение.
 *
 * Замер с сервера: из двенадцати запросов пять падали ровно на 10,5 с с
 * UND_ERR_CONNECT_TIMEOUT, а удачные отвечали за 250–300 мс. Пакеты
 * теряются именно при установке соединения, и десяти секунд по умолчанию
 * не хватает, чтобы TCP успел переслать SYN.
 *
 * Отсюда два решения: потолок поднят до двадцати пяти секунд, а живое
 * соединение держится дольше промежутка между опросами — тогда обычный
 * прогон переиспользует готовое и не подключается заново вовсе.
 *
 * Нужен именно fetch из пакета: глобальный берёт undici, встроенный в
 * Node, и наш диспетчер до него не достаёт.
 */
const dispatcher = new Agent({
  connect: { timeout: 25_000 },
  keepAliveTimeout: 90_000,
  keepAliveMaxTimeout: 180_000,
});

/** Человек в мини-приложении — в том виде, в котором его отдаёт выгрузка. */
export interface TelegramPerson {
  id: string;
  telegramId: string | null;
  username: string | null;
  name: string;
}

export interface TelegramTeacher extends TelegramPerson {
  subjects: string[];
}

export interface TelegramStudent extends TelegramPerson {
  links: { subject: string; teacherId: string; teacherName: string }[];
}

export interface TelegramLessonPayload {
  id: string;
  date: string;
  startTime: string;
  endTime: string;
  subject: string | null;
  topic: string;
  comment: string;
  homework: { text: string; updatedAt: string | null };
  teacher: TelegramPerson;
  student: TelegramPerson;
}

export interface TelegramLessonsResponse {
  from: string;
  to: string;
  generatedAt: string;
  lessons: TelegramLessonPayload[];
}

const DEFAULT_TELEGRAM_API_URL = 'https://diary-api.sotochka-api.ru';

/**
 * Клиент мини-приложения в Telegram. Ходит общим ключом от имени школы:
 * своего пользователя у платформы там нет и быть не может.
 */
@Injectable()
export class TelegramApiService {
  private readonly logger = new Logger(TelegramApiService.name);

  constructor(private config: ConfigService) {}

  private get baseUrl(): string {
    return this.config.get<string>('TELEGRAM_API_URL') || DEFAULT_TELEGRAM_API_URL;
  }

  private get platformKey(): string {
    // без запасного значения в коде: нет PLATFORM_KEY — интеграция выключена
    return this.config.get<string>('PLATFORM_KEY') || '';
  }

  /** Настроена ли интеграция вообще — по этому признаку молчит и крон. */
  get isConfigured(): boolean {
    return Boolean(this.baseUrl && this.platformKey);
  }

  private async request<T>(path: string, options?: { method?: string; body?: unknown }): Promise<T> {
    const base = this.baseUrl;
    const key = this.platformKey;
    if (!base || !key) {
      throw new ServiceUnavailableException('Интеграция с Telegram не настроена');
    }

    // Хвостовой слэш в переменной окружения дал бы «//integration» в пути.
    const url = `${base.replace(/\/+$/, '')}${path}`;
    const method = options?.method || 'GET';
    const headers: Record<string, string> = {
      'X-Platform-Key': key,
    };
    let body: string | undefined;
    if (options?.body) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    let response: Awaited<ReturnType<typeof undiciFetch>> | null = null;
    let lastReason = '';

    /**
     * Две попытки. Пауза между ними — три секунды: неудачи приходят
     * окнами по полминуты-минуте, и повтор через полсекунды попадал в то
     * же самое окно, отчего обе попытки падали подряд.
     *
     * Дальше растягивать незачем: прогон и так может занять почти минуту,
     * а следующий опрос по расписанию уже на подходе и попробует заново.
     *
     * Повторяем только обрыв связи. Ответ с кодом ошибки осмысленный:
     * 403 не станет успешным оттого, что мы спросим ещё раз.
     */
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        response = await undiciFetch(url, {
          method,
          headers,
          body,
          dispatcher,
          // Потолок на весь запрос — с запасом над таймаутом соединения,
          // иначе он срубал бы попытку раньше, чем та успевала подключиться.
          signal: AbortSignal.timeout(30_000),
        });
        break;
      } catch (error) {
        // У сетевых ошибок undici настоящая причина лежит в cause, а само
        // сообщение — неинформативное «fetch failed».
        const cause = (error as { cause?: { code?: string } })?.cause?.code;
        lastReason = cause ?? (error instanceof Error ? error.message : String(error));
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }

    if (!response) {
      this.logger.warn(`Мини-приложение недоступно (${url}): ${lastReason}`);
      throw new ServiceUnavailableException('Мини-приложение недоступно');
    }

    if (!response.ok) {
      this.logger.warn(`Мини-приложение ответило ${response.status} на ${path}`);
      throw new ServiceUnavailableException(`Мини-приложение ответило ${response.status}`);
    }

    return (await response.json()) as T;
  }

  getUsers() {
    return this.request<{ teachers: TelegramTeacher[]; students: TelegramStudent[] }>(
      '/integration/users',
    );
  }

  getLessons(from: string, to: string) {
    return this.request<TelegramLessonsResponse>(
      `/integration/lessons?from=${from}&to=${to}`,
    );
  }

  /** Оповещение Дневника о прикреплении/записи ученика к преподавателю */
  syncEnroll(payload: {
    platformUserId: string;
    teacherId: string;
    subjects: string[];
    studentName: string;
    studentEmail?: string;
    studentPhone?: string;
  }) {
    return this.request<{ ok: boolean }>('/integration/sync-enroll', {
      method: 'POST',
      body: payload,
    });
  }
}
