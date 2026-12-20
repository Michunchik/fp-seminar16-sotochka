import { Body, Controller, Get, HttpCode, Param, Post, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { PaymentsService } from './payments.service';
import { CheckoutDto } from './dto/checkout.dto';

@ApiTags('payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('config')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  getConfig() {
    return this.payments.getPublicConfig();
  }

  @Get('tariffs')
  async getTariffs() {
    return {
      tariffs: await this.payments.getEffectiveTariffRates(),
    };
  }

  @Get('my-tariff')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.STUDENT)
  async getMyTariff(@CurrentUser() user: UserDocument) {
    return this.payments.getMyTariff(user._id.toString());
  }

  @Post('checkout')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.STUDENT)
  @Throttle({ default: { limit: 30, ttl: 60 * 60 * 1000 } })
  async checkout(@CurrentUser() user: UserDocument, @Body() body: CheckoutDto) {
    return this.payments.createCheckout(user, body);
  }

  @Post('verify/:orderId')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.STUDENT)
  @Throttle({ default: { limit: 30, ttl: 60 * 1000 } })
  async verifyOrder(@CurrentUser() user: UserDocument, @Param('orderId') orderId: string) {
    return this.payments.verifyOrder(user._id.toString(), orderId);
  }

  /**
   * Публичные webhook-эндпоинты для уведомлений Т-Банка.
   * Подлинность запроса проверяется по SHA-256 подписи Token.
   */
  @Post('webhook')
  async webhook(@Body() payload: Record<string, any>, @Res() res: Response) {
    const result = await this.payments.handleWebhook(payload ?? {});
    if (!result.ok) {
      return res.status(400).type('text/plain').send('FAIL');
    }
    return res.status(200).type('text/plain').send('OK');
  }

  @Post('tbank/webhook')
  async tbankWebhook(@Body() payload: Record<string, any>, @Res() res: Response) {
    const result = await this.payments.handleWebhook(payload ?? {});
    if (!result.ok) {
      return res.status(400).type('text/plain').send('FAIL');
    }
    return res.status(200).type('text/plain').send('OK');
  }
}
