import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { CreateTicketDto, ReplyTicketDto, UpdateTicketStatusDto } from './dto/support.dto';
import { SupportService } from './support.service';

@ApiTags('support')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('support')
export class SupportController {
  constructor(private readonly supportService: SupportService) {}

  @Post('tickets')
  @HttpCode(201)
  create(@CurrentUser() user: UserDocument, @Body() dto: CreateTicketDto) {
    return this.supportService.create(user, dto);
  }

  @Get('tickets/my')
  getMyTickets(@CurrentUser() user: UserDocument) {
    return this.supportService.getMyTickets(user);
  }

  @Get('tickets/:id')
  getById(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.supportService.getById(user, id);
  }

  @Post('tickets/:id/reply')
  @HttpCode(200)
  addReply(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
    @Body() dto: ReplyTicketDto,
  ) {
    return this.supportService.addReply(user, id, dto);
  }

  // ===== Админ-методы =====

  @Get('admin/tickets')
  @Roles(UserRole.ADMIN)
  adminGetAll(
    @Query('status') status?: string,
    @Query('category') category?: string,
  ) {
    return this.supportService.adminGetAll({ status, category });
  }

  @Patch('admin/tickets/:id')
  @Roles(UserRole.ADMIN)
  adminUpdate(
    @Param('id') id: string,
    @Body() dto: UpdateTicketStatusDto,
  ) {
    return this.supportService.adminUpdate(id, dto);
  }
}
