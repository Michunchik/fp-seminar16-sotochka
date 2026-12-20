import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import { LeadsService } from './leads.service';
import { CreateLeadDto } from './dto/create-lead.dto';

@ApiTags('leads')
@Controller('public/leads')
export class LeadsController {
  constructor(private leads: LeadsService) {}

  // 20 в час с адреса — с запасом на школьный Wi-Fi, но не резиновый лимит:
  // ручка без авторизации дёргает внешний Telegram на каждый вызов.
  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60 * 60 * 1000 } })
  create(@Body() dto: CreateLeadDto) {
    return this.leads.send(dto);
  }
}
