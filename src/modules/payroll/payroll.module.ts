import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SchoolSettings, SchoolSettingsSchema } from '../../schemas/school-settings.schema';
import { TgSchedule, TgScheduleSchema } from '../../schemas/tg-schedule.schema';
import { TgUser, TgUserSchema } from '../../schemas/tg-user.schema';
import { TelegramLink, TelegramLinkSchema } from '../../schemas/telegram-link.schema';
import { PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TgSchedule.name, schema: TgScheduleSchema },
      { name: TgUser.name, schema: TgUserSchema },
      { name: SchoolSettings.name, schema: SchoolSettingsSchema },
      { name: TelegramLink.name, schema: TelegramLinkSchema },
    ]),
  ],
  controllers: [PayrollController],
  providers: [PayrollService],
})
export class PayrollModule {}
