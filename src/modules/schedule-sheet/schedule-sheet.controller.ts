import { BadRequestException, Controller, Get, HttpCode, NotFoundException, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { SheetsAppKeyGuard } from '../../common/guards/sheets-app-key.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../schemas/user.schema';
import { ScheduleSheetService } from './schedule-sheet.service';

@ApiTags('schedule-sheet')
@Controller('schedule-sheet')
export class ScheduleSheetController {
  constructor(private readonly sheet: ScheduleSheetService) {}

  // ===== Администратор =====

  @Get('status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  status() {
    return { configured: this.sheet.isConfigured };
  }

  /** Выгрузить сейчас, не дожидаясь очередного цикла. */
  @Post('sync')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  async syncNow() {
    await this.sheet.sync();
    return { ok: true };
  }

  // ===== Боковая панель Apps Script внутри таблицы =====
  // У неё нет аккаунта платформы — пускаем по отдельному общему ключу,
  // а не JWT (см. SheetsAppKeyGuard).

  @Get('public/teachers')
  @UseGuards(SheetsAppKeyGuard)
  publicTeachers() {
    return this.sheet.listTeachers();
  }

  @Get('public/week')
  @UseGuards(SheetsAppKeyGuard)
  async publicWeek(@Query('teacherId') teacherId: string, @Query('monday') monday?: string) {
    if (!teacherId) throw new BadRequestException('Не указан teacherId');
    const week = await this.sheet.getTeacherWeek(teacherId, monday);
    if (!week) throw new NotFoundException('Преподаватель не найден');
    return week;
  }
}
