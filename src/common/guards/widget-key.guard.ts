import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';

/**
 * Защищает публичный API слепка свободных окон для внешних виджетов (Тильда, калькуляторы тарифов).
 *
 * Принимает ключ через:
 * 1. Заголовок 'x-widget-key'
 * 2. Заголовок 'authorization: Bearer <token>'
 * 3. Query-параметр ?token=... или ?api_key=...
 *
 * При наличии переменной ALLOWED_WIDGET_ORIGINS (через запятую) проверяет заголовок Origin/Referer.
 */
@Injectable()
export class WidgetKeyGuard implements CanActivate {
  constructor(private config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const validTokens = [
      this.config.get<string>('TILDA_WIDGET_KEY'),
      this.config.get<string>('PUBLIC_WIDGET_KEY'),
      this.config.get<string>('PLATFORM_KEY'),
    ].filter(Boolean) as string[];

    const req = context.switchToHttp().getRequest();

    // Извлечение ключа из заголовков или query
    let given: string | undefined = req.headers['x-widget-key'];

    if (!given && req.headers['authorization']) {
      const authHeader = req.headers['authorization'];
      if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        given = authHeader.slice(7).trim();
      }
    }

    if (!given && req.query) {
      given = (req.query.token || req.query.api_key || req.query.key) as string | undefined;
    }

    if (typeof given !== 'string' || !given) {
      throw new ForbiddenException('Неверный или отсутствующий токен доступа к расписанию');
    }

    // Сравнение постоянного времени против списка допустимых ключей
    const givenBuf = Buffer.from(given);
    const isValid = validTokens.some((expected) => {
      const expectedBuf = Buffer.from(expected);
      return givenBuf.length === expectedBuf.length && timingSafeEqual(givenBuf, expectedBuf);
    });

    if (!isValid) {
      throw new ForbiddenException('Неверный или отсутствующий токен доступа к расписанию');
    }

    // Опциональная проверка разрешенных доменов Origin / Referer
    const allowedOriginsRaw = this.config.get<string>('ALLOWED_WIDGET_ORIGINS');
    if (allowedOriginsRaw) {
      const allowed = allowedOriginsRaw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

      if (allowed.length > 0) {
        const origin = (req.headers['origin'] || req.headers['referer'] || '') as string;
        const normalized = origin.toLowerCase();

        const isAllowed = allowed.some(
          (domain) => domain === '*' || normalized.includes(domain),
        );

        if (!isAllowed && origin) {
          throw new ForbiddenException(`Доступ с домена ${origin} запрещён`);
        }
      }
    }

    return true;
  }
}
