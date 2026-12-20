import { IntegrationService } from '../integration/integration.service';
import { Controller, ForbiddenException, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ProgressService } from './progress.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

@ApiTags('progress')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class ProgressController {
  constructor(
    private progressService: ProgressService,
    private integration: IntegrationService,
  ) {}

  /** Учитель видит прогресс только привязанных к нему учеников; админ — любого. */
  private async assertMyStudent(user: UserDocument, studentId: string) {
    if (user.role === UserRole.ADMIN) return;
    if (!(await this.integration.boundStudentIds(user)).has(String(studentId))) {
      throw new ForbiddenException('Это не ваш ученик');
    }
  }

  @Get('me/progress')
  @Roles(UserRole.STUDENT)
  myProgress(@CurrentUser() user: UserDocument) {
    return this.progressService.findForStudent(user._id.toString());
  }

  @Get('students/:id/progress')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  async studentProgress(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    await this.assertMyStudent(user, id);
    return this.progressService.findForStudent(id);
  }

  @Post('students/:id/progress/recompute')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  async recompute(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    await this.assertMyStudent(user, id);
    return this.progressService.recompute(id);
  }

  @Get('courses/:courseId/test-progress')
  @Roles(UserRole.STUDENT)
  myCourseTestProgress(@CurrentUser() user: UserDocument, @Param('courseId') courseId: string) {
    return this.progressService.courseTestProgress(courseId, user._id.toString());
  }

  @Get('courses/:courseId/test-progress/:studentId')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  async studentCourseTestProgress(
    @CurrentUser() user: UserDocument,
    @Param('courseId') courseId: string,
    @Param('studentId') studentId: string,
  ) {
    await this.assertMyStudent(user, studentId);
    return this.progressService.courseTestProgress(courseId, studentId);
  }
}
