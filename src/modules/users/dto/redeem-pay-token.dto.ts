import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class RedeemPayTokenDto {
  @ApiProperty({ description: 'Подписанный токен активации оплаченного счёта (<shortId>.<sig>)' })
  @IsString()
  @MaxLength(120)
  payToken: string;

  @ApiProperty({ required: false, description: 'Подтверждение замены преподавателя при конфликте' })
  @IsOptional()
  @IsBoolean()
  replace?: boolean;
}
