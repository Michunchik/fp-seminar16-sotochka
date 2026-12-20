import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { TicketCategory, TicketStatus } from '../../../schemas/support-ticket.schema';

export class TicketAttachmentDto {
  @ApiProperty()
  @IsString()
  url: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  fileName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  fileSize?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  mimeType?: string;
}

export class CreateTicketDto {
  @ApiProperty({ enum: TicketCategory, default: TicketCategory.OTHER })
  @IsEnum(TicketCategory, { message: 'Некорректная категория обращения' })
  category: TicketCategory;

  @ApiProperty({ minLength: 3, maxLength: 200 })
  @IsString()
  @MinLength(3, { message: 'Тема обращения должна быть от 3 символов' })
  @MaxLength(200, { message: 'Тема обращения не более 200 символов' })
  title: string;

  @ApiProperty({ minLength: 5, maxLength: 4000 })
  @IsString()
  @MinLength(5, { message: 'Описание обращения должно быть от 5 символов' })
  @MaxLength(4000, { message: 'Описание обращения не более 4000 символов' })
  description: string;

  @ApiProperty({ type: [TicketAttachmentDto], required: false })
  @IsOptional()
  @IsArray()
  attachments?: TicketAttachmentDto[];
}

export class ReplyTicketDto {
  @ApiProperty({ minLength: 1, maxLength: 4000 })
  @IsString()
  @MinLength(1, { message: 'Текст ответа не может быть пустым' })
  @MaxLength(4000, { message: 'Текст ответа не более 4000 символов' })
  text: string;

  @ApiProperty({ type: [TicketAttachmentDto], required: false })
  @IsOptional()
  @IsArray()
  attachments?: TicketAttachmentDto[];
}

export class UpdateTicketStatusDto {
  @ApiProperty({ enum: TicketStatus })
  @IsEnum(TicketStatus, { message: 'Некорректный статус обращения' })
  status: TicketStatus;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  adminNote?: string;
}
