import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TelegramLink, TelegramLinkSchema } from '../../schemas/telegram-link.schema';
import { TgUser, TgUserSchema } from '../../schemas/tg-user.schema';
import {
  TgSchedule,
  TgScheduleSchema,
  TgScheduleTemplate,
  TgScheduleTemplateSchema,
} from '../../schemas/tg-schedule.schema';
import { TeachingService } from './teaching.service';
import { TeachingController } from './teaching.controller';
import { PublicScheduleController } from './public-schedule.controller';
import { WidgetKeyGuard } from '../../common/guards/widget-key.guard';

/**
 * Ведение расписания преподавателем и публичный защищенный API для внешних виджетов.
 * Работает поверх коллекций, общих с мини-приложением в Telegram, — синхронизировать нечего, запись одна.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TgSchedule.name, schema: TgScheduleSchema },
      { name: TgScheduleTemplate.name, schema: TgScheduleTemplateSchema },
      { name: TgUser.name, schema: TgUserSchema },
      { name: TelegramLink.name, schema: TelegramLinkSchema },
    ]),
  ],
  controllers: [TeachingController, PublicScheduleController],
  providers: [TeachingService, WidgetKeyGuard],
  exports: [TeachingService],
})
export class TeachingModule {}
