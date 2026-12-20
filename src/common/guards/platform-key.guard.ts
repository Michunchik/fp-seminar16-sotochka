import { CanActivate, ExecutionContext, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';

/**
 * Пропускает запросы мини-приложения — сервер к серверу, без пользователя.
 * Свой JWT платформы тут не годится: у мини-приложения нет ни аккаунта на
 * платформе, ни способа его завести.
 *
 * Ключ не задан — не пускаем никого: забытая переменная окружения не должна
 * оборачиваться открытым эндпоинтом.
 */
@Injectable()
export class PlatformKeyGuard implements CanActivate {
  constructor(private config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.get<string>('PLATFORM_KEY');
    if (!expected) throw new ServiceUnavailableException('Интеграция не настроена');

    const given = context.switchToHttp().getRequest().headers['x-platform-key'];
    if (typeof given !== 'string' || given.length !== expected.length) {
      throw new ForbiddenException('Недостаточно прав');
    }

    // Сравнение постоянного времени: обычное === выходит на первом
    // несовпадении и выдаёт длину совпавшего префикса временем ответа.
    if (!timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new ForbiddenException('Недостаточно прав');
    }

    return true;
  }
}
