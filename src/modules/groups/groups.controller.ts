import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { GroupsService } from './groups.service';
import { CreateGroupDto, UpdateGroupDto, UpdateGroupMembersDto } from './dto/group.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';

@ApiTags('groups')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('groups')
export class GroupsController {
  constructor(private groupsService: GroupsService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  findAll(@CurrentUser() user: UserDocument, @Query('teacherId') teacherId?: string) {
    // учитель видит только свои группы: без этого он мог бы подставить чужой
    // teacherId в query и прочитать состав (имена, email) чужих учеников
    const scoped = user.role === UserRole.TEACHER ? user._id.toString() : teacherId;
    return this.groupsService.findAll(scoped);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  async findOne(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    const group = await this.groupsService.findOne(id);
    const ownerId =
      typeof group.teacherId === 'object' ? String((group.teacherId as { _id: unknown })._id) : String(group.teacherId);
    if (user.role === UserRole.TEACHER && ownerId !== user._id.toString()) {
      throw new ForbiddenException('Это не ваша группа');
    }
    return group;
  }

  @Post()
  @Roles(UserRole.ADMIN)
  create(@Body() dto: CreateGroupDto) {
    return this.groupsService.create(dto);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN)
  update(@Param('id') id: string, @Body() dto: UpdateGroupDto) {
    return this.groupsService.update(id, dto);
  }

  @Put(':id/students')
  @Roles(UserRole.ADMIN)
  setMembers(@Param('id') id: string, @Body() dto: UpdateGroupMembersDto) {
    return this.groupsService.setMembers(id, dto);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN)
  remove(@Param('id') id: string) {
    return this.groupsService.remove(id);
  }
}
