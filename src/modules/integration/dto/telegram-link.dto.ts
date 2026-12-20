import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsMongoId, IsOptional, IsString, MaxLength } from 'class-validator';
import { UserRole } from '../../../schemas/user.schema';

export class CreateTelegramLinkDto {
  @ApiProperty({ description: 'Пользователь платформы' })
  @IsMongoId()
  platformUserId: string;

  @ApiProperty({ description: 'Идентификатор человека в базе мини-приложения' })
  @IsString()
  @MaxLength(64)
  telegramUserId: string;

  @ApiProperty({ required: false, description: 'Telegram ID — для опознания в списке' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  telegramId?: string;

  @ApiProperty({ required: false, description: 'Имя в Telegram на момент привязки' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  telegramName?: string;

  @ApiProperty({ enum: UserRole, description: 'Должна совпадать с ролью на платформе' })
  @IsEnum(UserRole)
  role: UserRole;
}
