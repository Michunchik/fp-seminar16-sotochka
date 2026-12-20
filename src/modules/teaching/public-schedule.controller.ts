import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { TeachingService, FreeSlotsSnapshotResponse } from './teaching.service';
import { WidgetKeyGuard } from '../../common/guards/widget-key.guard';

/**
 * Публичный защищенный API для внешних виджетов (калькуляторы тарифов на Тильде, партнерские витрины).
 *
 * Отдает актуальный слепок свободных окон преподавателей школы с фильтрацией по предмету,
 * датам и преподавателю. Защищен токеном доступа (x-widget-key или ?token=...) и проверкой домена.
 */
@ApiTags('public-schedule')
@Controller('v1/public/schedule')
@UseGuards(WidgetKeyGuard)
export class PublicScheduleController {
  constructor(private readonly teaching: TeachingService) {}

  @Get('free-slots')
  @ApiOperation({
    summary: 'Получить слепок свободных окон преподавателей для виджета бронирования',
    description:
      'Возвращает свободные окна на ближайшие 30 дней с группировкой по датам, учителям и предметам. Конфиденциальные данные учеников исключены.',
  })
  @ApiQuery({ name: 'subject', required: false, description: 'Фильтр по предмету (например, Математика)' })
  @ApiQuery({ name: 'from', required: false, description: 'Начальная дата YYYY-MM-DD (по умолчанию сегодня)' })
  @ApiQuery({ name: 'to', required: false, description: 'Конечная дата YYYY-MM-DD' })
  @ApiQuery({ name: 'days', required: false, description: 'Количество дней вперёд (по умолчанию 30, макс 60)' })
  @ApiQuery({ name: 'teacherId', required: false, description: 'ID конкретного преподавателя' })
  @ApiResponse({ status: 200, description: 'Актуальный слепок свободных окон' })
  @ApiResponse({ status: 403, description: 'Неверный токен доступа или запрещенный домен' })
  async getFreeSlots(
    @Query('subject') subject?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('days') days?: string,
    @Query('teacherId') teacherId?: string,
  ): Promise<FreeSlotsSnapshotResponse> {
    const daysNum = days ? parseInt(days, 10) : undefined;
    return this.teaching.getFreeSlotsSnapshot({
      subject,
      from,
      to,
      days: daysNum,
      teacherId,
    });
  }
}
