import { Controller, Get } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { ApiTags } from '@nestjs/swagger';

/**
 * Публичный (без JWT) эндпоинт для мониторинга и healthcheckّов Docker/балансировщика.
 * Наружу отдаёт только факт живости — ни версий зависимостей, ни строки подключения.
 */
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(@InjectConnection() private connection: Connection) {}

  @Get()
  check() {
    // 1 = connected по классификации mongoose
    const dbUp = this.connection.readyState === 1;
    return {
      status: dbUp ? 'ok' : 'degraded',
      db: dbUp ? 'connected' : 'disconnected',
      // ревизия из образа, а не из рабочего каталога: показывает, какой код
      // реально выполняется, даже если контейнер не пересоздали после git pull
      revision: process.env.APP_REVISION ?? 'unknown',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }
}
