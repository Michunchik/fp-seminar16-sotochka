import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { BankAdminService, AdminActor } from './bank-admin.service';
import {
  AdminAuditQueryDto,
  AdminBackfillHashesDto,
  AdminBulkActionDto,
  AdminCreateTaskDto,
  AdminDismissDuplicateDto,
  AdminDuplicatesQueryDto,
  AdminImportTasksDto,
  AdminMergeDuplicatesDto,
  AdminSearchTasksDto,
  AdminSyncSnapshotsDto,
  AdminUpdateTaskDto,
} from './dto/admin-bank.dto';

function toActor(user: UserDocument): AdminActor {
  return {
    userId: String(user._id),
    email: user.email || String(user._id),
  };
}

@ApiTags('bank-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('v1/admin/bank')
export class BankAdminController {
  constructor(private readonly adminService: BankAdminService) {}

  @Get('stats')
  @ApiOperation({ summary: 'Сводная статистика базы заданий (активные, корзина, покрытие)' })
  getStats() {
    return this.adminService.getStats();
  }

  @Get('tasks')
  @ApiOperation({ summary: 'Серверная пагинация и фильтрация заданий банка для админки' })
  listTasks(@Query() query: AdminSearchTasksDto) {
    return this.adminService.listTasks(query);
  }

  @Get('tasks/:id')
  @ApiOperation({ summary: 'Детали задания + использование в test_snapshots + история аудита' })
  getTaskDetail(@Param('id') id: string) {
    return this.adminService.getTaskDetail(id);
  }

  @Post('tasks')
  @ApiOperation({ summary: 'Создание нового задания с проверкой дубля по content_hash' })
  createTask(@Body() dto: AdminCreateTaskDto, @CurrentUser() user: UserDocument) {
    return this.adminService.createTask(dto, toActor(user));
  }

  @Patch('tasks/:id')
  @ApiOperation({ summary: 'Редактирование задания в банке с записью diff в аудит' })
  updateTask(
    @Param('id') id: string,
    @Body() dto: AdminUpdateTaskDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.adminService.updateTask(id, dto, toActor(user));
  }

  @Post('tasks/:id/sync-snapshots')
  @ApiOperation({ summary: 'Ручное обновление изменённого задания в активных test_snapshots' })
  syncSnapshots(
    @Param('id') id: string,
    @Body() dto: AdminSyncSnapshotsDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.adminService.syncSnapshots(id, dto, toActor(user));
  }

  @Delete('tasks/:id')
  @ApiOperation({ summary: 'Мягкое удаление в Корзину (или ?hard=true из Корзины)' })
  deleteTask(
    @Param('id') id: string,
    @Query('hard') hard: string | undefined,
    @CurrentUser() user: UserDocument,
  ) {
    return this.adminService.deleteTask(id, hard === 'true' || hard === '1', toActor(user));
  }

  @Post('tasks/:id/restore')
  @ApiOperation({ summary: 'Восстановление задания из Корзины' })
  restoreTask(@Param('id') id: string, @CurrentUser() user: UserDocument) {
    return this.adminService.restoreTask(id, toActor(user));
  }

  @Post('tasks/bulk')
  @ApiOperation({ summary: 'Массовые операции над заданиями (метаданные, корзина, удаление)' })
  bulkAction(@Body() dto: AdminBulkActionDto, @CurrentUser() user: UserDocument) {
    return this.adminService.bulkAction(dto, toActor(user));
  }

  @Post('import')
  @ApiOperation({ summary: 'Пакетный импорт с Dry-Run и Smart Enrich дедупликацией' })
  importBatch(@Body() dto: AdminImportTasksDto, @CurrentUser() user: UserDocument) {
    return this.adminService.importBatch(dto, toActor(user));
  }

  @Get('duplicates')
  @ApiOperation({ summary: 'Поиск точных (content_hash) и похожих (>= threshold) дубликатов' })
  findDuplicates(@Query() query: AdminDuplicatesQueryDto) {
    return this.adminService.findDuplicates(query);
  }

  @Post('duplicates/merge')
  @ApiOperation({ summary: 'Умное слияние дубликатов в одну карточку' })
  mergeDuplicates(@Body() dto: AdminMergeDuplicatesDto, @CurrentUser() user: UserDocument) {
    return this.adminService.mergeDuplicates(dto, toActor(user));
  }

  @Post('duplicates/dismiss')
  @ApiOperation({ summary: 'Пометить пару заданий как НЕ дубликаты' })
  dismissDuplicate(@Body() dto: AdminDismissDuplicateDto) {
    return this.adminService.dismissDuplicate(dto);
  }

  @Get('audit')
  @ApiOperation({ summary: 'Журнал изменений банка заданий' })
  listAudit(@Query() query: AdminAuditQueryDto) {
    return this.adminService.listAudit(query);
  }

  @Post('audit/:logId/rollback')
  @ApiOperation({ summary: 'Откат изменения или удаления по записи аудита' })
  rollbackAudit(@Param('logId') logId: string, @CurrentUser() user: UserDocument) {
    return this.adminService.rollbackAudit(logId, toActor(user));
  }

  @Post('backfill-hashes')
  @ApiOperation({ summary: 'Создание индексов и дозаполнение content_hash / shingle_hashes батчами' })
  backfillHashes(@Body() dto: AdminBackfillHashesDto) {
    return this.adminService.backfillHashes(dto.batchSize);
  }
}
