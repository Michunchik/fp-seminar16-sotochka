import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { DiaryService } from './diary.service';

@ApiTags('diary')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('diary')
export class DiaryController {
  constructor(private diary: DiaryService) {}

  /** Ученики учителя для выбора в дневнике. */
  @Get('students')
  @Roles(UserRole.TEACHER)
  students(@CurrentUser() user: UserDocument) {
    return this.diary.boundStudents(user);
  }

  /**
   * Дневник: ученик получает свой (studentId игнорируется), преподаватель —
   * привязанного ученика, админ — любого.
   */
  @Get()
  @Roles(UserRole.STUDENT, UserRole.TEACHER, UserRole.ADMIN)
  get(
    @CurrentUser() user: UserDocument,
    @Query('studentId') studentId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.diary.get(user, studentId, from, to);
  }
}
