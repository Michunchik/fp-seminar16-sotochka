import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Payment, PaymentSchema } from '../../schemas/payment.schema';
import { User, UserSchema } from '../../schemas/user.schema';
import { Course, CourseSchema } from '../../schemas/course.schema';
import { TelegramLink, TelegramLinkSchema } from '../../schemas/telegram-link.schema';
import { UsersModule } from '../users/users.module';
import { LeadsModule } from '../leads/leads.module';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Payment.name, schema: PaymentSchema },
      { name: User.name, schema: UserSchema },
      { name: Course.name, schema: CourseSchema },
      { name: TelegramLink.name, schema: TelegramLinkSchema },
    ]),
    UsersModule,
    LeadsModule,
  ],
  controllers: [PaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
