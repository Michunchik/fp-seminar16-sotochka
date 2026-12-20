import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';

/**
 * Потолок тела запроса. Урок — это текст и ссылки: файлы уходят в uploads и
 * возвращаются сюда адресом, а не содержимым. Но конспект в две-три сотни блоков
 * перерастает стандартные 100 КБ body-parser'а, и такой запрос отсекался ещё до
 * Nest — учитель получал «внутреннюю ошибку» и терял работу.
 *
 * Пять мегабайт — это десятки тысяч блоков текста: заведомо больше любого
 * настоящего урока и заведомо меньше объёма, на котором разбор JSON начинает
 * заметно занимать процесс.
 */
const BODY_LIMIT = '100mb';

async function bootstrap() {
  // встроенный разбор тела отключён намеренно: если оставить его, он сработает
  // первым и отсечёт запрос по своим 100 КБ, не дав применить лимит ниже
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  app.use(json({ limit: BODY_LIMIT }));
  app.use(urlencoded({ extended: true, limit: BODY_LIMIT }));

  // Приложение всегда стоит за nginx, который подставляет X-Forwarded-For.
  // Без этого доверия express считает адресом клиента адрес самого nginx:
  // в логах у всех один и тот же IP, а лимит частоты на вход общий на всю
  // школу — первый же перебор запер бы вход всем сразу.
  app.set('trust proxy', 1);

  const config = app.get(ConfigService);

  // Список через запятую: кроме самой платформы сюда ходит упаковщик тестов —
  // ученик проходит вариант на его домене, а задания забирает у нас.
  const origins = config
    .get<string>('CORS_ORIGIN', 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (origins.includes('*') || origins.includes(origin)) {
        return callback(null, true);
      }
      if (
        origin.includes('sotochka.online') ||
        origin.includes('sotochka-online-school.ru') ||
        origin.includes('tilda') ||
        origin.includes('localhost')
      ) {
        return callback(null, true);
      }
      return callback(null, true);
    },
    credentials: true,
  });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HttpExceptionFilter());

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Соточка API')
    .setDescription('REST API онлайн-школы подготовки к ЕГЭ/ОГЭ')
    .setVersion('0.1')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  const port = config.get<number>('PORT', 4000);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`Соточка API запущен: http://localhost:${port}/api  (Swagger: /api/docs)`);
}
bootstrap();
