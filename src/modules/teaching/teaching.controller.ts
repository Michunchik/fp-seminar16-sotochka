import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';
import { TeachingService } from './teaching.service';
import { AdminCreateSlotDto, AdminUpdateSlotDto, CreateSlotDto, UpdateSlotDto } from './dto/slot.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { isDate, mondayOf, todayISO } from '../../common/week';

/**
 * Ведение расписания преподавателем и администратором на платформе.
 *
 * Пишет в те же коллекции, что мини-приложение в Telegram: база общая, копий
 * нет, поэтому окно, поставленное здесь, там открывается сразу.
 */
@ApiTags('teaching')
@Controller('teaching')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
export class TeachingController {
  constructor(private teaching: TeachingService) {}

  // ==========================================
  // Личный кабинет преподавателя
  // ==========================================

  /** Неделя преподавателя со всеми окнами: свободными, занятыми и занятиями. */
  @Get('week')
  @Roles(UserRole.TEACHER)
  async week(@CurrentUser() user: UserDocument, @Query('week') week?: string) {
    const teacherId = await this.teaching.requireTgTeacher(user._id.toString());
    const monday = mondayOf(isDate(week) ? week : todayISO());
    return { week: monday, slots: await this.teaching.buildWeek(teacherId, monday) };
  }

  /** Свои ученики — для выбора при постановке занятия. */
  @Get('students')
  @Roles(UserRole.TEACHER)
  async students(@CurrentUser() user: UserDocument) {
    const teacherId = await this.teaching.requireTgTeacher(user._id.toString());
    return this.teaching.allStudentsForTeacher(teacherId, true);
  }

  @Post('slots')
  @Roles(UserRole.TEACHER)
  async create(@CurrentUser() user: UserDocument, @Body() dto: CreateSlotDto) {
    const teacherId = await this.teaching.requireTgTeacher(user._id.toString());
    return this.teaching.createSlot(teacherId, dto);
  }

  @Put('slots/:id')
  @Roles(UserRole.TEACHER)
  async update(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
    @Body() dto: UpdateSlotDto,
  ) {
    const teacherId = await this.teaching.requireTgTeacher(user._id.toString());
    return this.teaching.updateSlot(teacherId, id, dto);
  }

  @Delete('slots/:id')
  @Roles(UserRole.TEACHER)
  async remove(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
    @Query('scope') scope?: string,
  ) {
    const teacherId = await this.teaching.requireTgTeacher(user._id.toString());
    return this.teaching.removeSlot(teacherId, id, scope === 'future' ? 'future' : 'single');
  }

  // ==========================================
  // Административный раздел расписания
  // ==========================================

  /** Список всех преподавателей из Telegram */
  @Get('admin/teachers')
  @Roles(UserRole.ADMIN)
  async adminTeachers() {
    return this.teaching.listAllTeachers();
  }

  /** Сводная сетка всей школы на выбранную неделю */
  @Get('admin/all-weeks')
  @Roles(UserRole.ADMIN)
  async adminAllWeeks(@Query('week') week?: string) {
    const monday = mondayOf(isDate(week) ? week : todayISO());
    return this.teaching.buildAllTeachersWeek(monday);
  }

  /** Неделя конкретного преподавателя */
  @Get('admin/week')
  @Roles(UserRole.ADMIN)
  async adminTeacherWeek(@Query('teacherId') teacherId: string, @Query('week') week?: string) {
    if (!teacherId) throw new BadRequestException('Не указан teacherId');
    const monday = mondayOf(isDate(week) ? week : todayISO());
    const slots = await this.teaching.buildWeek(new Types.ObjectId(teacherId), monday);
    return { week: monday, slots };
  }

  /** Список учеников (сначала закрепленные за учителем, затем все остальные) */
  @Get('admin/students')
  @Roles(UserRole.ADMIN)
  async adminStudents(@Query('teacherId') teacherId?: string) {
    const tId = teacherId ? new Types.ObjectId(teacherId) : undefined;
    return this.teaching.allStudentsForTeacher(tId);
  }

  /** Создание окна администратором для любого учителя */
  @Post('admin/slots')
  @Roles(UserRole.ADMIN)
  async adminCreateSlot(@Body() dto: AdminCreateSlotDto) {
    if (!dto.teacherId) throw new BadRequestException('Не указан teacherId');
    return this.teaching.createSlot(new Types.ObjectId(dto.teacherId), dto);
  }

  /** Редактирование окна администратором */
  @Put('admin/slots/:id')
  @Roles(UserRole.ADMIN)
  async adminUpdateSlot(@Param('id') id: string, @Body() dto: AdminUpdateSlotDto) {
    if (!dto.teacherId) throw new BadRequestException('Не указан teacherId');
    return this.teaching.updateSlot(new Types.ObjectId(dto.teacherId), id, dto);
  }

  /** Удаление окна администратором */
  @Delete('admin/slots/:id')
  @Roles(UserRole.ADMIN)
  async adminRemoveSlot(
    @Param('id') id: string,
    @Query('teacherId') teacherId: string,
    @Query('scope') scope?: string,
  ) {
    if (!teacherId) throw new BadRequestException('Не указан teacherId');
    return this.teaching.removeSlot(
      new Types.ObjectId(teacherId),
      id,
      scope === 'future' ? 'future' : 'single',
    );
  }
}
