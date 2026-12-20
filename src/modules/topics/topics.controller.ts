import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TopicsService } from './topics.service';
import { CreateTopicDto, ReorderDto, UpdateTopicDto } from './dto/topic.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

@ApiTags('topics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('topics')
export class TopicsController {
  constructor(private topicsService: TopicsService) {}

  @Get()
  findByCourse(@CurrentUser() user: UserDocument, @Query('courseId') courseId: string) {
    return this.topicsService.findByCourse(user, courseId);
  }

  /** Закрытые в демо разделы курса: только названия и число уроков */
  @Get('locked')
  lockedForDemo(@CurrentUser() user: UserDocument, @Query('courseId') courseId: string) {
    return this.topicsService.lockedForDemo(user, courseId);
  }

  @Get(':id')
  findOne(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.topicsService.findOne(user, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  create(@CurrentUser() user: UserDocument, @Body() dto: CreateTopicDto) {
    return this.topicsService.create(user, dto);
  }

  @Put('reorder/:courseId')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  reorder(@CurrentUser() user: UserDocument, @Param('courseId') courseId: string, @Body() dto: ReorderDto) {
    return this.topicsService.reorder(user, courseId, dto);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  update(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: UpdateTopicDto) {
    return this.topicsService.update(user, id, dto);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  remove(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.topicsService.remove(user, id);
  }
}
