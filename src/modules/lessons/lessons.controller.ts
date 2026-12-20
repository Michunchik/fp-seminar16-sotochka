import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { LessonsService } from './lessons.service';
import { CreateLessonDto, ReorderLessonsDto, UpdateLessonDto } from './dto/lesson.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

@ApiTags('lessons')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('lessons')
export class LessonsController {
  constructor(private lessonsService: LessonsService) {}

  @Get()
  find(
    @CurrentUser() user: UserDocument,
    @Query('topicId') topicId?: string,
    @Query('courseId') courseId?: string,
  ) {
    if (courseId) return this.lessonsService.findByCourse(courseId, user);
    return this.lessonsService.findByTopic(topicId as string, user);
  }

  @Get(':id')
  findOne(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.lessonsService.findOne(id, user);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  create(@CurrentUser() user: UserDocument, @Body() dto: CreateLessonDto) {
    return this.lessonsService.create(user, dto);
  }

  @Put('reorder/:topicId')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  reorder(@CurrentUser() user: UserDocument, @Param('topicId') topicId: string, @Body() dto: ReorderLessonsDto) {
    return this.lessonsService.reorder(user, topicId, dto);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  update(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: UpdateLessonDto) {
    return this.lessonsService.update(user, id, dto);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  remove(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.lessonsService.remove(user, id);
  }
}
