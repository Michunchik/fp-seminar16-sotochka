import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Заявка с калькулятора на лендинге (sotochka-online-school.ru). Публичная
 * ручка без авторизации — лендинг на Тильде не может ходить с токеном
 * платформы, поэтому границы задаёт только формат полей и лимит частоты
 * запросов на контроллере, а не личность вызывающего.
 */
export class CreateLeadDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  email?: string;

  @ApiProperty({ required: false, description: 'Готовое текстовое резюме заказа для сообщения в Telegram' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  summary?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  subjects?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  details?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  period?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  discount?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  total?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  trialSubject?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  trialTeacher?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  trialDate?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  trialTime?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  trialSlot?: string;

  @ApiProperty({ required: false, description: 'Номер заказа с витрины оплаты (ST-...)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  order_id?: string;

  @ApiProperty({ required: false, description: 'Например: «Оплата подтверждена клиентом»' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  status?: string;
}
