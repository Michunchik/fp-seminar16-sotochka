import { CanActivate, ExecutionContext, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';

/**
 * Пропускает запросы боковой панели Apps Script внутри Google-таблицы —
 * сервер к серверу, без пользователя платформы. Свой ключ, а не PLATFORM_KEY
 * мини-приложения: компрометация одного канала не должна открывать другой.
 */
@Injectable()
export class SheetsAppKeyGuard implements CanActivate {
  constructor(private config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.get<string>('SHEETS_APP_KEY');
    if (!expected) throw new ServiceUnavailableException('Панель не настроена');

    const given = context.switchToHttp().getRequest().headers['x-sheets-key'];
    if (typeof given !== 'string' || given.length !== expected.length) {
      throw new ForbiddenException('Недостаточно прав');
    }

    if (!timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new ForbiddenException('Недостаточно прав');
    }

    return true;
  }
}
