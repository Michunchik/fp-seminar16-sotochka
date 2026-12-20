import { Body, Controller, ForbiddenException, Delete, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UsersService } from './users.service';
import {
  CreateUserDto,
  GrantFullAccessDto,
  SetStudentTeachersDto,
  UpdateAccessDto,
  UpdateStudentExamDto,
  UpdateTeacherSubjectsDto,
  UpdateUserRoleDto,
} from './dto/create-user.dto';
import { Throttle } from '@nestjs/throttler';
import { SetDemoCoursesDto, UpdateLeadDto, UpdateMeDto } from '../auth/dto/register.dto';
import { AcceptInviteDto } from './dto/accept-invite.dto';
import { RedeemPayTokenDto } from './dto/redeem-pay-token.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { Subject } from '../../schemas/subject.enum';

@ApiTags('users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('users')
export class UsersController {
  constructor(private usersService: UsersService) {}

  // GET /users — только admin, как явно указано в задании
  @Get()
  @Roles(UserRole.ADMIN)
  findAll(@Query('role') role?: UserRole) {
    return this.usersService.findAll(role);
  }

  /** Список демо-учеников для дашборда менеджера */
  @Get('demo')
  @Roles(UserRole.ADMIN)
  findDemo() {
    return this.usersService.findDemoStudents();
  }

  /**
   * Поиск ученика по имени или почте — преподавателю, чтобы связать своего
   * ученика из Telegram с его аккаунтом.
   *
   * Именно поиск, а не список: выгрузка всех отдала бы каждому преподавателю
   * имена и почты двух сотен чужих учеников. Здесь нужно знать, кого ищешь,
   * и ответ ограничен двадцатью строками.
   */
  @Get('search')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  search(@Query('q') q?: string) {
    return this.usersService.searchStudents(q ?? '');
  }

  /**
   * Ученики, закреплённые за мной администратором, — получатели ДЗ.
   * Route объявлен перед «:id» ниже — иначе «my-students» ловился бы как id.
   */
  @Get('my-students')
  @Roles(UserRole.TEACHER)
  myStudents(@CurrentUser() user: UserDocument) {
    return this.usersService.findStudentsForTeacher(user._id.toString());
  }

  /**
   * Принятие инвайта преподавателя действующим учеником:
   * прикрепление учителя, открытие курсов и запуск связки с Telegram/CRM.
   */
  @Post('accept-invite')
  @Roles(UserRole.STUDENT)
  acceptInvite(
    @CurrentUser() user: UserDocument,
    @Body() dto: AcceptInviteDto,
  ) {
    return this.usersService.acceptTeacherInvite(user._id.toString(), dto);
  }

  @Post('redeem-pay-token')
  redeemPayToken(
    @CurrentUser() user: UserDocument,
    @Body() dto: RedeemPayTokenDto,
  ) {
    return this.usersService.redeemPayToken(user._id.toString(), dto);
  }

  @Post('redeem-teacher-token')
  redeemTeacherToken(
    @CurrentUser() user: UserDocument,
    @Body() body: { teacherToken?: string },
  ) {
    return this.usersService.redeemTeacherToken(user._id.toString(), String(body?.teacherToken || ''));
  }

  @Put(':id/subjects')
  @Roles(UserRole.ADMIN)
  setSubjects(@Param('id') id: string, @Body() dto: UpdateTeacherSubjectsDto) {
    return this.usersService.setTeacherSubjects(id, dto.subjects);
  }

  /** Прикрепление ученика к учителю(-ям) — админ, для выдачи ДЗ без Telegram */
  @Put(':id/teachers')
  @Roles(UserRole.ADMIN)
  setStudentTeachers(@Param('id') id: string, @Body() dto: SetStudentTeachersDto) {
    return this.usersService.setStudentTeachers(id, dto.teacherIds);
  }

  @Patch(':id/role')
  @Roles(UserRole.ADMIN)
  setRole(@Param('id') id: string, @Body() dto: UpdateUserRoleDto) {
    return this.usersService.setRole(id, dto.role, dto.subjects);
  }

  @Patch(':id/exam')
  @Roles(UserRole.ADMIN)
  setStudentExam(@Param('id') id: string, @Body() dto: UpdateStudentExamDto) {
    return this.usersService.setStudentExam(id, dto.examType);
  }

  /** Прямое переключение демо/полный доступ на весь аккаунт ученика */
  @Patch(':id/access')
  @Roles(UserRole.ADMIN)
  setAccess(@Param('id') id: string, @Body() dto: UpdateAccessDto) {
    return this.usersService.setDemoStatus(id, dto.isDemo, dto.restrictToCourses === true);
  }

  /** Точечная выдача полного доступа ученику по одному предмету */
  @Post(':id/full-access')
  @Roles(UserRole.ADMIN)
  grantFullAccess(@Param('id') id: string, @Body() dto: GrantFullAccessDto) {
    return this.usersService.grantFullAccessSubject(id, dto.subject);
  }

  /** Отзыв точечно выданного полного доступа по предмету */
  @Delete(':id/full-access/:subject')
  @Roles(UserRole.ADMIN)
  revokeFullAccess(@Param('id') id: string, @Param('subject') subject: Subject) {
    return this.usersService.revokeFullAccessSubject(id, subject);
  }

  // Создание учителей/админов — только admin. Ученики регистрируются сами через /auth/register.
  @Post()
  @Roles(UserRole.ADMIN)
  create(@Body() dto: CreateUserDto) {
    return this.usersService.createByAdmin(dto);
  }

  /**
   * Свой профиль правит сам владелец — то, что не спрашивали при регистрации.
   * Роли не ограничиваем: id берётся из токена, чужой профиль сюда не подставить.
   */
  @Patch('me')
  async updateMe(@CurrentUser() user: UserDocument, @Body() dto: UpdateMeDto) {
    const updated = await this.usersService.updateSelf(user._id.toString(), dto);
    return {
      id: updated._id.toString(),
      email: updated.email,
      fullName: updated.fullName,
      role: updated.role,
      studentProfile: updated.studentProfile,
      teacherProfile: updated.teacherProfile,
    };
  }

  /** Итоги демо: что решил, средний результат, пробелы. */
  @Get('me/demo-summary')
  @Roles(UserRole.STUDENT)
  demoSummary(@CurrentUser() user: UserDocument) {
    return this.usersService.getDemoSummary(user._id.toString());
  }

  /** «Продолжить» в демо: заявка менеджеру и ссылка в Telegram с кодом. */
  @Post('me/continue')
  @Roles(UserRole.STUDENT)
  @Throttle({ default: { limit: 10, ttl: 60 * 60 * 1000 } })
  continueAfterDemo(@CurrentUser() user: UserDocument) {
    return this.usersService.requestContinue(user._id.toString());
  }

  /** Менеджер: статус, заметка, продление демо. */
  @Patch(':id/lead')
  @Roles(UserRole.ADMIN)
  async updateLead(@Param('id') id: string, @Body() dto: UpdateLeadDto) {
    await this.usersService.updateLead(id, dto);
    return { ok: true };
  }

  /** Ученик с демо-аккаунтом выбирает, к каким курсам (до 4) хочет демо-доступ */
  @Patch('me/demo-courses')
  @Roles(UserRole.STUDENT)
  async setDemoCourses(@CurrentUser() user: UserDocument, @Body() dto: SetDemoCoursesDto) {
    const updated = await this.usersService.setDemoCourses(user._id.toString(), dto.courseIds);
    return { studentProfile: updated.studentProfile };
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  async findOne(@CurrentUser() me: UserDocument, @Param('id') id: string) {
    const user = await this.usersService.findById(id);
    // учитель читает карточку только себя и своих закреплённых учеников: раньше
    // любому учителю отдавался профиль любого пользователя школы
    if (me.role === UserRole.TEACHER && String(user._id) !== String(me._id)) {
      const mine = (user.studentProfile?.teacherIds ?? []).some((t) => String(t) === String(me._id));
      if (user.role !== UserRole.STUDENT || !mine) {
        throw new ForbiddenException('Карточка этого пользователя вам недоступна');
      }
    }
    return user;
  }
}
