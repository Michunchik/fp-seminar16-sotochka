import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BankTask, BankTaskSchema } from '../../schemas/bank-task.schema';
import { BankTopic, BankTopicSchema } from '../../schemas/bank-topic.schema';
import { BankAuditLog, BankAuditLogSchema } from '../../schemas/bank-audit-log.schema';
import { TestSnapshot, TestSnapshotSchema } from '../../schemas/test-snapshot.schema';
import { TestAttempt, TestAttemptSchema } from '../../schemas/test-attempt.schema';
import { Homework, HomeworkSchema } from '../../schemas/homework.schema';
import { BankService } from './bank.service';
import { BankAdminService } from './bank-admin.service';
import { BankController } from './bank.controller';
import { BankAdminController } from './bank-admin.controller';
import { V1Controller } from './v1.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: BankTask.name, schema: BankTaskSchema },
      { name: BankTopic.name, schema: BankTopicSchema },
      { name: BankAuditLog.name, schema: BankAuditLogSchema },
      { name: TestSnapshot.name, schema: TestSnapshotSchema },
      { name: TestAttempt.name, schema: TestAttemptSchema },
      // Только чтобы deleteSnapshot мог проверить, не прикреплён ли вариант
      // к домашнему заданию — своего провайдера у HomeworkModule этому
      // модулю подключать незачем, хватает модели.
      { name: Homework.name, schema: HomeworkSchema },
    ]),
  ],
  controllers: [BankController, BankAdminController, V1Controller],
  providers: [BankService, BankAdminService],
  exports: [BankService, BankAdminService],
})
export class BankModule {}
