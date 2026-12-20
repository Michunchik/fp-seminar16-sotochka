import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IntegrationService } from './integration.service';
import { CreateTelegramLinkDto } from './dto/telegram-link.dto';
import { LinkMyStudentDto, RequestMyTelegramDto } from './dto/telegram-self.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { PlatformKeyGuard } from '../../common/guards/platform-key.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { ALL_SUBJECTS } from '../../schemas/subject.enum';

@ApiTags('integration')
@Controller('integration')
export class IntegrationController {
  constructor(private integration: IntegrationService) {}

  /** Публичный справочник предметов школы (Source of Truth для Дневника и CRM). */
  @Get('subjects')
  subjects() {
    return ALL_SUBJECTS;
  }

  // ===== Ученик =====

  /**
   * Свои занятия из Telegram. Ученику — те, где он ученик, преподавателю —
   * те, где он ведёт. Администратору здесь пусто: он смотрит чужие
   * расписания через person-lessons, а своего у него нет.
   */
  @Get('my-lessons')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  myLessons(
    @CurrentUser() user: UserDocument,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    if (user.role !== UserRole.STUDENT && user.role !== UserRole.TEACHER) return [];

    return this.integration.findLessonsForMe(
      user.role === UserRole.STUDENT ? 'student' : 'teacher',
      user._id.toString(),
      from,
      to,
    );
  }

  @Get('my-homework')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  myHomework(@CurrentUser() user: UserDocument) {
    return this.integration.findHomeworkForStudent(user._id.toString());
  }

  // ===== Своя привязка: раздел «Синхронизация с Telegram» в профиле =====

  @Get('my-telegram')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  myTelegram(@CurrentUser() user: UserDocument) {
    return this.integration.getMyTelegram(user);
  }

  @Post('my-telegram')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  requestMyTelegram(@CurrentUser() user: UserDocument, @Body() dto: RequestMyTelegramDto) {
    return this.integration.requestMyTelegram(user, dto.username);
  }

  @Delete('my-telegram')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  cancelMyTelegram(@CurrentUser() user: UserDocument) {
    return this.integration.cancelMyTelegramRequest(user);
  }

  // ===== Преподаватель и его ученики =====

  @Get('my-students')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.TEACHER)
  myStudents(@CurrentUser() user: UserDocument) {
    return this.integration.myTelegramStudents(user);
  }

  /** Найти ученика в Telegram по нику — показать, кого нашли, до привязки. */
  @Get('find-student')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  findStudent(@Query('username') username: string) {
    if (!username?.trim()) throw new BadRequestException('Укажите ник в Telegram');
    return this.integration.findTelegramStudent(username);
  }

  /** Связать ученика с его аккаунтом на платформе. */
  @Post('my-students/link')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.TEACHER)
  linkMyStudent(@CurrentUser() user: UserDocument, @Body() dto: LinkMyStudentDto) {
    return this.integration.linkStudentByTelegramId(user, dto.telegramId, dto.platformUserId);
  }

  // ===== Администратор =====

  @Get('link-requests')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  linkRequests() {
    return this.integration.listLinkRequests();
  }

  @Post('link-requests/:id/approve')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  approveRequest(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.integration.resolveLinkRequest(id, true, user._id.toString());
  }

  @Post('link-requests/:id/reject')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  rejectRequest(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.integration.resolveLinkRequest(id, false, user._id.toString());
  }

  @Get('status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  status() {
    return this.integration.getStatus();
  }

  /** Люди из мини-приложения вместе с тем, к кому они привязаны. */
  @Get('directory')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  directory() {
    return this.integration.getDirectory();
  }

  @Get('links')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  links() {
    return this.integration.listLinks();
  }

  /**
   * Неделя конкретного человека из Telegram. Ученика — его занятия,
   * преподавателя — все, включая учеников, которых ещё не привязали.
   */
  @Get('person-lessons')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  personLessons(
    @Query('kind') kind: string,
    @Query('telegramId') telegramId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    if (kind !== 'student' && kind !== 'teacher') {
      throw new BadRequestException('kind должен быть student или teacher');
    }
    if (!telegramId) throw new BadRequestException('Не указан telegramId');

    return this.integration.findLessonsForPerson(kind, telegramId, from, to);
  }

  @Post('links')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  createLink(@CurrentUser() user: UserDocument, @Body() dto: CreateTelegramLinkDto) {
    return this.integration.createLink(dto, user._id.toString());
  }

  @Delete('links/:id')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  removeLink(@Param('id') id: string) {
    return this.integration.removeLink(id);
  }

  /** Синхронизировать сейчас, не дожидаясь очередного опроса. */
  @Post('sync')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  syncNow() {
    return this.integration.sync();
  }

  // ===== Мини-приложение =====

  /**
   * Толчок «расписание изменилось». Тело не читаем намеренно: данные
   * платформа забирает сама, поэтому подделать содержимое расписания
   * через этот вход нельзя — в худшем случае вызовут лишний опрос.
   */
  @Post('webhook')
  @HttpCode(202)
  @UseGuards(PlatformKeyGuard)
  webhook() {
    this.integration.requestSync();
    return { accepted: true };
  }
}
