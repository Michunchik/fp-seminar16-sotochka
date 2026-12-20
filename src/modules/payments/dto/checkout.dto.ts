import { IsArray, IsEmail, IsEnum, IsIn, IsOptional, IsString } from 'class-validator';
import { PAY_SOURCES, TARIFF_IDS, type PaySource, type TariffId } from '../../../common/payments.constants';
import { Subject } from '../../../schemas/subject.enum';

export class CheckoutDto {
  @IsOptional()
  @IsIn(TARIFF_IDS)
  tariffId?: TariffId | null;

  @IsOptional()
  @IsArray()
  @IsEnum(Subject, { each: true })
  subjects?: Subject[];

  @IsOptional()
  @IsIn([1, 2, 3])
  lessonsPerWeek?: number;

  @IsOptional()
  @IsIn([60, 90, 120])
  durationMinutes?: number;

  @IsOptional()
  @IsIn([0, 1, 2, 3])
  callsPerMonth?: number;

  @IsOptional()
  @IsIn(['month', 'year'])
  period?: 'month' | 'year';

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsIn(PAY_SOURCES)
  source?: PaySource;

  @IsOptional()
  @IsString()
  returnOrigin?: string;
}
