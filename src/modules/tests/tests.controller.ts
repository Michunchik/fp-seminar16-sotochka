import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TestsService } from './tests.service';
import { CreateTestDto, UpdateTestDto } from './dto/test.dto';
import { SubmitAttemptDto } from './dto/submit-attempt.dto';
import { AttemptsService } from '../attempts/attempts.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

/**
 * Guard'ы висят на классе, а не поштучно на методах. Раньше их навешивали на
 * каждый метод отдельно, и на списке тестов guard просто забыли: GET /tests без
 * заголовка авторизации отдавал все тесты школы целиком, вместе с isCorrect и
 * числовыми ответами. Общая защита на классе означает, что забыть её на новом
 * методе уже нельзя.
 */
@ApiTags('tests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('tests')
export class TestsController {
  constructor(
    private testsService: TestsService,
    private attemptsService: AttemptsService,
  ) {}

  /**
   * Список тестов урока. Ученику отдаётся без ключей: страница урока дёргает
   * этот же адрес, чтобы показать «к уроку есть проверочная», и полная версия
   * приезжала бы ему в браузер ещё до начала попытки.
   */
  @Get()
  findAll(@CurrentUser() user: UserDocument, @Query('lessonId') lessonId?: string) {
    return this.testsService.findAll(user, lessonId);
  }

  /** Тесты по предметам учителя — для выбора при выдаче ДЗ, не весь банк школы. */
  @Get('assignable')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  findAssignable(@CurrentUser() user: UserDocument) {
    return this.testsService.findAssignable(user);
  }

  // Учителю/админу — полная версия теста с правильными ответами (для редактирования).
  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  findOneFull(@Param('id') id: string) {
    return this.testsService.findOneFull(id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  create(@CurrentUser() user: UserDocument, @Body() dto: CreateTestDto) {
    return this.testsService.create(dto, user);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  update(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: UpdateTestDto) {
    return this.testsService.update(id, dto, user);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  remove(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.testsService.remove(id, user);
  }

  // Ученик начинает попытку — получает "очищенную" версию без ответов.
  @Post(':id/start')
  @Roles(UserRole.STUDENT)
  start(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.attemptsService.start(id, user);
  }

  // id теста в пути не используется в логике (attemptId уникален и самодостаточен),
  // но оставлен в маршруте по спецификации для консистентности REST-путей.
  @Post(':id/submit')
  @Roles(UserRole.STUDENT)
  submit(@CurrentUser() user: UserDocument, @Body() dto: SubmitAttemptDto) {
    return this.attemptsService.submit(user._id.toString(), dto.attemptId, dto.answers);
  }
}
