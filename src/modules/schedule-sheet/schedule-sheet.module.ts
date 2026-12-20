import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TgUser, TgUserSchema } from '../../schemas/tg-user.schema';
import { TeachingModule } from '../teaching/teaching.module';
import { ScheduleSheetService } from './schedule-sheet.service';
import { ScheduleSheetController } from './schedule-sheet.controller';

/**
 * Живая выгрузка расписания всех преподавателей в Google Sheets.
 * Данные берёт из TeachingModule (общая с мини-приложением база),
 * своих коллекций не заводит.
 */
@Module({
  imports: [MongooseModule.forFeature([{ name: TgUser.name, schema: TgUserSchema }]), TeachingModule],
  controllers: [ScheduleSheetController],
  providers: [ScheduleSheetService],
})
export class ScheduleSheetModule {}
