import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { status, message } = this.describe(exception);

    // стек пишем только для настоящих аварий: разобранная ошибка клиента в логе
    // выглядит как падение сервера и мешает искать реальные поломки
    if (status === HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(`${request.method} ${request.url}`, (exception as Error)?.stack);
    }

    response.status(status).json({
      statusCode: status,
      path: request.url,
      timestamp: new Date().toISOString(),
      message,
    });
  }

  /**
   * Не всякая ошибка приходит сюда как HttpException, и раньше всё «прочее»
   * становилось пятисотым с текстом «внутренняя ошибка». За этим прятались две
   * вполне объяснимых ситуации, каждая из которых выглядела для человека как
   * авария сервера:
   *
   *   — слишком большое тело запроса: body-parser отсекает его до Nest и несёт
   *     собственный статус 413. Учитель, сохраняя длинный урок, терял работу и
   *     не понимал почему;
   *   — кривой идентификатор в адресе: Mongoose бросает CastError, а это
   *     ошибка клиента, а не сервера.
   */
  private describe(exception: unknown): { status: number; message: unknown } {
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      const message = typeof body === 'string' ? body : (body as { message?: unknown })?.message;
      return { status: exception.getStatus(), message: message ?? 'Ошибка запроса' };
    }

    if ((exception as Error)?.name === 'CastError') {
      return {
        status: HttpStatus.BAD_REQUEST,
        message: 'Некорректный идентификатор в адресе запроса',
      };
    }

    // ошибки express и body-parser несут статус в самом объекте
    const carried = (exception as { status?: number; statusCode?: number })?.status
      ?? (exception as { statusCode?: number })?.statusCode;

    if (typeof carried === 'number' && carried >= 400 && carried < 600) {
      const message =
        carried === HttpStatus.PAYLOAD_TOO_LARGE
          ? 'Материал слишком большой, чтобы сохранить его целиком. ' +
            'Разбейте урок на несколько или вынесите крупные файлы во вложения.'
          : ((exception as Error)?.message ?? 'Запрос не принят');
      return { status: carried, message };
    }

    return { status: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Внутренняя ошибка сервера' };
  }
}
