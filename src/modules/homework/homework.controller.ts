import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { HomeworkService } from './homework.service';
import { CreateHomeworkDto, GradeHomeworkDto, GradeSubmissionDto, SubmitHomeworkDto, UpdateHomeworkDto } from './dto/homework.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

@ApiTags('homework')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('homework')
export class HomeworkController {
  constructor(private homeworkService: HomeworkService) {}

  @Get()
  findByLesson(@CurrentUser() user: UserDocument, @Query('lessonId') lessonId: string) {
    return this.homeworkService.findByLesson(lessonId, user);
  }

  /** Задания, которые выдал я, — со статусом по каждому ученику. */
  @Get('issued')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  issued(@CurrentUser() user: UserDocument) {
    return this.homeworkService.findByTeacher(user._id.toString());
  }

  /** Задания, выданные мне. */
  @Get('mine')
  @Roles(UserRole.STUDENT)
  mine(@CurrentUser() user: UserDocument) {
    return this.homeworkService.findForStudent(user);
  }

  // Ниже маршрут с параметром: объявленные выше «issued» и «mine» иначе
  // попали бы в него как :id и вернули «не найдено».
  @Get(':id')
  findOne(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.homeworkService.findOne(id, user);
  }

  @Get(':id/submissions')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  findSubmissions(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.homeworkService.findSubmissions(id, user);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  create(@CurrentUser() user: UserDocument, @Body() dto: CreateHomeworkDto) {
    return this.homeworkService.create(user, dto);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  update(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: UpdateHomeworkDto) {
    return this.homeworkService.update(id, dto, user);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  remove(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.homeworkService.remove(id, user);
  }

  // Ученик прикрепляет файл/текст
  @Post(':id/submit')
  @Roles(UserRole.STUDENT)
  submit(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: SubmitHomeworkDto) {
    return this.homeworkService.submit(id, user._id.toString(), dto);
  }

  // Учитель ставит оценку + комментарий
  @Put(':id/grade')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  grade(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: GradeHomeworkDto) {
    return this.homeworkService.grade(id, dto, user);
  }

  // То же по адресу работы: PATCH /homework/:id/submissions/:studentId
  @Patch(':id/submissions/:studentId')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  gradeSubmission(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
    @Param('studentId') studentId: string,
    @Body() dto: GradeSubmissionDto,
  ) {
    return this.homeworkService.grade(id, { ...dto, studentId }, user);
  }
}
