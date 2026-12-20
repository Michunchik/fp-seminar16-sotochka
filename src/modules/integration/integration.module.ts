import { TgUser, TgUserSchema } from '../../schemas/tg-user.schema';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TelegramLesson, TelegramLessonSchema } from '../../schemas/telegram-lesson.schema';
import { TelegramLink, TelegramLinkSchema } from '../../schemas/telegram-link.schema';
import {
  TelegramLinkRequest,
  TelegramLinkRequestSchema,
} from '../../schemas/telegram-link-request.schema';
import { User, UserSchema } from '../../schemas/user.schema';
import { IntegrationService } from './integration.service';
import { IntegrationController } from './integration.controller';
import { TelegramApiService } from './telegram-api.service';

/**
 * Расписание из мини-приложения в Telegram. Платформа здесь только
 * читатель: занятия ведут преподаватели в Telegram, сюда они приезжают
 * копией и правке через API не подлежат.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TelegramLesson.name, schema: TelegramLessonSchema },
      { name: TelegramLink.name, schema: TelegramLinkSchema },
      { name: TelegramLinkRequest.name, schema: TelegramLinkRequestSchema },
      { name: User.name, schema: UserSchema },
      { name: TgUser.name, schema: TgUserSchema },
    ]),
  ],
  controllers: [IntegrationController],
  providers: [IntegrationService, TelegramApiService],
  exports: [IntegrationService, TelegramApiService],
})
export class IntegrationModule {}
