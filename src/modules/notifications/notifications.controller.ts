import { Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument } from '../../schemas/user.schema';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private notifications: NotificationsService) {}

  /** Свои уведомления, новые сверху. Постранично: before — время последнего из уже полученных. */
  @Get()
  list(@CurrentUser() user: UserDocument, @Query('limit') limit?: string, @Query('before') before?: string) {
    return this.notifications.list(String(user._id), limit ? Number(limit) : 20, before);
  }

  /** Лёгкий запрос для значка: его опрашивает каждая открытая вкладка. */
  @Get('unread-count')
  async unread(@CurrentUser() user: UserDocument) {
    return { count: await this.notifications.unreadCount(String(user._id)) };
  }

  // Маршруты со словом объявлены выше «:id/read», иначе «read-all» ловился бы как id
  @Post('read-all')
  @HttpCode(200)
  readAll(@CurrentUser() user: UserDocument) {
    return this.notifications.markAllRead(String(user._id));
  }

  @Post(':id/read')
  @HttpCode(200)
  async read(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    await this.notifications.markRead(String(user._id), id);
    return { ok: true };
  }
}
