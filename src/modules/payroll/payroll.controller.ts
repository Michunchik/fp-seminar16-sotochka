import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { PayrollService } from './payroll.service';

interface RangeQuery {
  period?: string;
  month?: string;
  from?: string;
  to?: string;
}

@ApiTags('payroll')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('payroll')
export class PayrollController {
  constructor(private payroll: PayrollService) {}

  /** Своя ведомость — только преподавателю. Чужую по параметру не запросить. */
  @Get('me')
  @Roles(UserRole.TEACHER)
  me(@CurrentUser() user: UserDocument, @Query() q: RangeQuery) {
    return this.payroll.forTeacher(user, q);
  }

  @Get('admin/overview')
  @Roles(UserRole.ADMIN)
  overview(@Query() q: RangeQuery) {
    return this.payroll.adminOverview(q);
  }

  @Get('admin/teacher/:telegramUserId')
  @Roles(UserRole.ADMIN)
  teacher(@Param('telegramUserId') id: string, @Query() q: RangeQuery) {
    return this.payroll.adminTeacher(id, q);
  }
}
