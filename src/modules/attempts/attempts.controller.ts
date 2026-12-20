import { Body, Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AttemptsService } from './attempts.service';
import { GradeEssayDto } from '../tests/dto/submit-attempt.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

@ApiTags('attempts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('attempts')
export class AttemptsController {
  constructor(private attemptsService: AttemptsService) {}

  /**
   * Журнал оценок. Учитель без ?groupId видит попытки только своих групп.
   *
   * Ученик тоже допущен, но строго к своим попыткам: id берётся из токена, а
   * studentId и groupId из запроса игнорируются. Без этого кабинет ученика
   * получал 403 на собственные оценки, и блок журнала в нём был мёртв.
   */
  @Get()
  @Roles(UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT)
  findJournal(
    @CurrentUser() user: UserDocument,
    @Query('studentId') studentId?: string,
    @Query('groupId') groupId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    if (user.role === UserRole.STUDENT) {
      return this.attemptsService.findJournal({ studentId: user._id.toString(), dateFrom, dateTo });
    }
    const restrictToTeacherId = user.role === UserRole.TEACHER ? user._id.toString() : undefined;
    return this.attemptsService.findJournal({ studentId, groupId, dateFrom, dateTo }, restrictToTeacherId);
  }

  /** Мои результаты по тестам: GET /attempts/my/latest?testIds=a,b,c (без параметра - все мои) */
  @Get('my/latest')
  @Roles(UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT)
  findMyLatest(@CurrentUser() user: UserDocument, @Query('testIds') testIds?: string) {
    return this.attemptsService.findMyLatest(user, testIds ? testIds.split(',') : undefined);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT)
  findOne(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.attemptsService.findOne(id, user);
  }

  @Patch(':id/grade-essay')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  gradeEssay(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: GradeEssayDto) {
    return this.attemptsService.gradeEssayAnswer(
      user,
      id,
      dto.questionId,
      dto.pointsAwarded,
      dto.teacherComment,
    );
  }
}
