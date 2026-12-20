import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { MongoThrottlerStorage } from './common/mongo-throttler.storage';
import { RateLimitModule } from './common/rate-limit.module';
// Планировщик задач. Псевдоним обязателен: собственный ScheduleModule
// платформы — это расписание занятий, совсем другая сущность.
import { ScheduleModule as CronModule } from '@nestjs/schedule';
import { LoggerMiddleware } from './common/middleware/logger.middleware';
import { CaslModule } from './casl/casl.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { GroupsModule } from './modules/groups/groups.module';
import { CoursesModule } from './modules/courses/courses.module';
import { TopicsModule } from './modules/topics/topics.module';
import { LessonsModule } from './modules/lessons/lessons.module';
import { TestsModule } from './modules/tests/tests.module';
import { AttemptsModule } from './modules/attempts/attempts.module';
import { HomeworkModule } from './modules/homework/homework.module';
import { ScheduleModule } from './modules/schedule/schedule.module';
import { ProgressModule } from './modules/progress/progress.module';
import { BankModule } from './modules/bank/bank.module';
import { HealthModule } from './modules/health/health.module';
import { ContentModule } from './modules/content/content.module';
import { PayrollModule } from './modules/payroll/payroll.module';
import { DiaryModule } from './modules/diary/diary.module';
import { ChatModule } from './modules/chat/chat.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { IntegrationModule } from './modules/integration/integration.module';
import { TeachingModule } from './modules/teaching/teaching.module';
import { ScheduleSheetModule } from './modules/schedule-sheet/schedule-sheet.module';
import { MailModule } from './modules/mail/mail.module';
import { SupportModule } from './modules/support/support.module';
import { LeadsModule } from './modules/leads/leads.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { BoardsModule } from './modules/boards/boards.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    /**
     * Общий потолок обращений с одного адреса. Он не про подбор паролей —
     * тот закрыт отдельными лимитами на /auth и блокировкой учётной записи, —
     * а про то, чтобы один клиент не смог занять API целиком.
     *
     * Порог высокий намеренно: кабинет — это SPA, которая при переходе между
     * экранами шлёт с десяток параллельных запросов, а за одним школьным
     * или домашним адресом сидит целый класс.
     */
    RateLimitModule,
    ThrottlerModule.forRootAsync({
      imports: [RateLimitModule],
      inject: [MongoThrottlerStorage],
      useFactory: (storage: MongoThrottlerStorage) => ({
        throttlers: [{ name: 'default', ttl: 60 * 1000, limit: 600 }],
        // Текст по умолчанию — «ThrottlerException: Too Many Requests». Его
        // видит человек в форме входа, поэтому он на русском и без упоминания
        // класса исключения. Место важно: внутри самих throttlers это поле
        // ничего не меняет, guard читает его только с уровня модуля.
        errorMessage: 'Слишком много запросов. Подождите немного и попробуйте снова.',
        // Счётчики в базе, а не в памяти процесса: иначе каждый деплой
        // обнулял их и выдавал перебору свежий запас попыток.
        storage,
      }),
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.get<string>('MONGODB_URI'),
      }),
    }),
    CronModule.forRoot(),
    CaslModule,
    ContentModule,
    NotificationsModule,
    ChatModule,
    DiaryModule,
    PayrollModule,
    UploadsModule,
    AuthModule,
    UsersModule,
    GroupsModule,
    CoursesModule,
    TopicsModule,
    LessonsModule,
    TestsModule,
    AttemptsModule,
    HomeworkModule,
    ScheduleModule,
    ProgressModule,
    BankModule,
    HealthModule,
    IntegrationModule,
    TeachingModule,
    ScheduleSheetModule,
    MailModule,
    SupportModule,
    LeadsModule,
    PaymentsModule,
    BoardsModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LoggerMiddleware).forRoutes('*');
  }
}
