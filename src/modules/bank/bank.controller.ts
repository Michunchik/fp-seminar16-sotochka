import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BankService } from './bank.service';
import { GenerateTestDto } from './dto/generate-test.dto';
import { CheckAnswersDto } from './dto/check-answers.dto';
import { CreateSnapshotDto } from './dto/create-snapshot.dto';
import { SubmitSnapshotDto } from './dto/submit-snapshot.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

@ApiTags('bank')
@Controller('bank')
export class BankController {
  constructor(private readonly bankService: BankService) {}

  // 1. Статус банка (наполненность)
  @Get('status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Проверка наполненности банка заданий' })
  status(@Query('subject') subject?: string) {
    return this.bankService.status(subject);
  }

  // 2. Список тем с количеством доступных задач
  @Get('topics')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  listTopics(
    @Query('subject') subject?: string,
    @Query('exam_type') examType?: string,
    @Query('withCounts') withCounts?: string,
  ) {
    return this.bankService.listTopics(subject, examType, withCounts === '1' || withCounts === 'true');
  }

  // 3. Список сохраненных вариантов пользователя («Мои варианты»)
  @Get('tests/my')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Список созданных вариантов текущего пользователя' })
  async listMyTests(
    @CurrentUser() user: UserDocument,
    @Query('subject') subject?: string,
    @Query('search') search?: string,
    @Query('onlyPinned') onlyPinned?: string,
  ) {
    return this.bankService.listMySnapshots(user._id.toString(), {
      subject,
      search,
      onlyPinned: onlyPinned === 'true' || onlyPinned === '1',
    });
  }

  /**
   * Разбор попытки по варианту — учителю и админу, а ученику только своя.
   * Ученик и так видит разбор сразу после прохождения в плеере, но вернуться
   * к нему из домашнего задания через сутки было нельзя.
   */
  @Get('attempts/:attemptId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT)
  @ApiOperation({ summary: 'Разбор попытки по варианту из тренажёра' })
  async attemptReview(@CurrentUser() user: UserDocument, @Param('attemptId') attemptId: string) {
    const review = await this.bankService.getAttemptReview(attemptId);
    if (user.role === UserRole.STUDENT && review.userId !== user._id.toString()) {
      throw new ForbiddenException('Это не ваша попытка');
    }
    return review;
  }

  // 4. Закрепление / открепление варианта
  // Только учитель и админ: варианты собирают они (конструктор /practice),
  // а раньше закрепить или открепить любой вариант мог и ученик.
  @Patch('tests/:testId/pin')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiOperation({ summary: 'Закрепление или открепление варианта теста' })
  async togglePinTest(@Param('testId') testId: string, @CurrentUser() user: UserDocument) {
    const isAdmin = user.role === UserRole.ADMIN;
    return this.bankService.togglePinSnapshot(testId, user._id.toString(), isAdmin);
  }

  // 5. Удаление варианта
  @Delete('tests/:testId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiOperation({ summary: 'Удаление созданного варианта теста' })
  async deleteTest(@Param('testId') testId: string, @CurrentUser() user: UserDocument) {
    const isAdmin = user.role === UserRole.ADMIN;
    return this.bankService.deleteSnapshot(testId, user._id.toString(), isAdmin);
  }

  // 6. Создание неизменяемого снапшота и генерация ссылки для Web-Packer Pro
  //
  // Только admin/teacher: конструктор собирает вариант из всего банка ФИПИ
  // без разбора по темам курса, а ученику (демо и с полным доступом
  // одинаково) положены только тесты, уже встроенные в уроки конкретных тем —
  // иначе прямой вызов этой ручки обходил бы весь демо-охват курса.
  @Post('tests/generate-link')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiOperation({ summary: 'Генерация снапшота варианта и ссылки для плеера' })
  async generateTestLink(@Body() dto: CreateSnapshotDto, @CurrentUser() user?: UserDocument) {
    return this.bankService.createTestSnapshot(dto, user?._id?.toString());
  }

  // Алиас для обратной совместимости / удобства
  @Post('tests/snapshot')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiOperation({ summary: 'Генерация снапшота варианта (алиас)' })
  async createSnapshot(@Body() dto: CreateSnapshotDto, @CurrentUser() user?: UserDocument) {
    return this.bankService.createTestSnapshot(dto, user?._id?.toString());
  }

  // 7. Публичная статистика банка (счётчик заданий) — для лендинга и
  // страниц входа/регистрации, без авторизации: никакого контента заданий,
  // только число, вместо жёстко зашитого в вёрстке.
  @Get('public/stats')
  @ApiOperation({ summary: 'Публичная статистика банка заданий (для лендинга и входа)' })
  publicStats() {
    return this.bankService.publicStats();
  }

  // 8. Публичные метаданные варианта для карточки-превью (без открытых ответов)
  @Get('public/test/:testId/details')
  @ApiOperation({ summary: 'Публичные метаданные теста для карточки-превью в уроке' })
  async getPublicTestDetails(@Param('testId') testId: string) {
    return this.bankService.getSnapshotDetails(testId);
  }

  // 9. Публичный манифест варианта для Headless-плеера Web-Packer (без JwtAuthGuard)
  @Get('public/test/:testId')
  @ApiOperation({ summary: 'Публичный манифест теста (для Web-Packer Pro, без авторизации)' })
  async getPublicTestManifest(@Param('testId') testId: string) {
    const test = await this.bankService.getSnapshotById(testId);
    if (!test) {
      throw new NotFoundException('Тест не найден или срок действия истек');
    }
    return test;
  }

  // 10. Публичная отправка результатов теста из Web-Packer Pro (без JwtAuthGuard)
  @Post('public/test/:testId/submit')
  @ApiOperation({ summary: 'Отправка результатов теста из Web-Packer Pro и получение решений' })
  async submitPublicTest(@Param('testId') testId: string, @Body() dto: SubmitSnapshotDto) {
    return this.bankService.submitSnapshot(testId, dto);
  }

  // 11. Локальная генерация теста (legacy)
  @Post('tests/generate')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiOperation({ summary: 'Локальная генерация теста (legacy)' })
  generate(@Body() dto: GenerateTestDto) {
    return this.bankService.generateTest(dto);
  }

  // 12. Локальная проверка ответов (legacy)
  @Post('tests/check')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Локальная проверка ответов (legacy)' })
  check(@Body() dto: CheckAnswersDto) {
    return this.bankService.checkAnswers(dto.answers);
  }
}
