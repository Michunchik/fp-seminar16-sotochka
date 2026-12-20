import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Узнаём вошедшего, но не требуем входа.
 *
 * Нужен там, где адрес публичный по замыслу, а знать автора всё же важно:
 * плеер вариантов открывается и по ссылке без аккаунта (так его и раздают в
 * Telegram), но если ученик вошёл — попытка должна лечь на его имя, иначе
 * результат домашнего задания не с кем связать. Раньше guard'а тут не было
 * вовсе: токен браузер присылал, а request.user никто не заполнял, и все
 * попытки писались с userId = null.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Ошибку проверки токена глотаем: просроченный или чужой токен для
    // публичного адреса — просто «зашли анонимно», а не отказ в доступе.
    try {
      await super.canActivate(context);
    } catch {
      /* анонимный доступ разрешён */
    }
    return true;
  }

  /** Passport по умолчанию бросает при отсутствии пользователя — здесь это норма. */
  handleRequest<TUser = unknown>(_err: unknown, user: TUser): TUser {
    return (user || null) as TUser;
  }
}
