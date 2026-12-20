import { ApiProperty } from '@nestjs/swagger';
import { IsMongoId, IsString, MaxLength, MinLength } from 'class-validator';

export class RequestMyTelegramDto {
  @ApiProperty({ description: 'Свой ник в Telegram, можно с «@»', example: '@sotochkaenjoyer' })
  @IsString()
  @MinLength(4, { message: 'Ник в Telegram — от 4 символов' })
  @MaxLength(40, { message: 'Ник в Telegram — до 32 символов' })
  username: string;
}

export class LinkMyStudentDto {
  @ApiProperty({ description: 'Идентификатор ученика в мини-приложении либо его Telegram ID' })
  @IsString()
  @MaxLength(64)
  telegramId: string;

  @ApiProperty({ description: 'Аккаунт ученика на платформе' })
  @IsMongoId()
  platformUserId: string;
}
