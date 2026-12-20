import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BankService } from './bank.service';
import { SearchTasksDto } from './dto/search-tasks.dto';
import { CreateV1TestDto } from './dto/create-v1-test.dto';
import { SubmitAttemptV1Dto } from './dto/submit-attempt-v1.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

@ApiTags('v1')
@Controller('v1')
export class V1Controller {
  constructor(private readonly bankService: BankService) {}

  // 1. Поиск по банку заданий (ЕГЭ №1–19, уровни A/B/C, темы ФИПИ)
  // Только учитель и админ: поиск отдаёт задания целиком, с ответами и
  // решениями, и пользуется им лишь конструктор вариантов /practice. Без входа
  // весь банк (60+ тысяч заданий) выкачивался за сотню запросов.
  @Get('tasks/search')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiOperation({ summary: 'Поиск заданий банка (ЕГЭ №1–19, уровни A/B/C, темы)' })
  async searchTasks(@Query() query: SearchTasksDto) {
    return this.bankService.searchTasks(query);
  }

  // 1b. Реальные номера заданий предмета — сколько их и какие, решает база,
  // а не жёстко зашитый диапазон (у разных предметов разное число заданий).
  @Get('tasks/exam-task-types')
  @ApiOperation({ summary: 'Список реальных номеров заданий (exam_task_type) предмета' })
  async getExamTaskTypes(
    @Query('subject') subject: string,
    @Query('exam_type') examType?: string,
  ) {
    const types = await this.bankService.getExamTaskTypes(subject, examType || 'ЕГЭ');
    return { types };
  }

  // 2. Создание и публикация теста из Конструктора
  //
  // Только admin/teacher — тот же Конструктор тестов, что и в bank.controller
  // (tests/generate-link): ученику, демо или с полным доступом, положены
  // только тесты, уже встроенные в уроки конкретных тем курса, а не
  // произвольный вариант из всего банка ФИПИ в обход демо-охвата.
  // Раньше ручка была вообще без @UseGuards — даже без входа в аккаунт.
  @Post('tests')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiOperation({ summary: 'Сохранение / публикация теста из Конструктора тестов' })
  async createTest(@Body() dto: CreateV1TestDto, @CurrentUser() user?: UserDocument) {
    return this.bankService.saveV1Test(dto, user?._id?.toString());
  }

  // 3. Сборка полного официального пробника (ЕГЭ или ОГЭ — по одному заданию на каждый реальный номер банка)
  @Post('tests/mock-exam')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiOperation({ summary: 'Сформировать официальный полный пробник (ЕГЭ или ОГЭ, 235 мин)' })
  async generateMockExam(
    @Body('subject') subject?: string,
    @Body('title') title?: string,
    @Body('examType') examType?: string,
    @CurrentUser() user?: UserDocument,
  ) {
    return this.bankService.generateMockExam(subject, user?._id?.toString(), title, examType);
  }

  // 4. Пополнение базы заданий эталонным JSON — только admin: импорт перезаписывает общий банк
  @Post('bank/import')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Импорт заданий банка в эталонном JSON-формате с дедупликацией' })
  async importTasks(
    @Body() payload: any,
    @Query('subject') subject?: string,
    @Query('source') source?: string,
    @Query('exam_type') examType?: string,
  ) {
    return this.bankService.importTasksJson(payload, subject, source, examType);
  }

  // 5. Публичный манифест теста для плеера (доступен без обязательной авторизации)
  @Get('public/test/:test_id')
  @ApiOperation({ summary: 'Публичный манифест теста для плеера платформы' })
  async getPublicTest(@Param('test_id') testId: string) {
    const test = await this.bankService.getPublicTest(testId);
    if (!test) {
      throw new NotFoundException('Тест не найден или срок действия истек');
    }
    return test;
  }

  /**
   * 6. Публичный прием результатов прохождения теста.
   *
   * Guard опциональный, а не отсутствующий: вариант раздают ссылкой и его
   * проходят без аккаунта, но у вошедшего ученика попытка должна лечь на его
   * имя — иначе результат домашнего задания не с кем связать. Раньше guard'а
   * не было вовсе, и @CurrentUser всегда приходил пустым: браузер присылал
   * токен, а request.user никто не заполнял, все попытки писались с
   * userId = null.
   */
  @Post('public/test/:test_id/submit')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Прием результатов прохождения теста' })
  async submitTestResult(
    @Param('test_id') testId: string,
    @Body() dto: SubmitAttemptV1Dto,
    @CurrentUser() user?: UserDocument,
  ) {
    return this.bankService.saveTestAttempt(testId, dto, user?._id?.toString());
  }
}
