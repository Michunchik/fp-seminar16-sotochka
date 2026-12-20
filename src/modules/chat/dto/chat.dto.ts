import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateThreadDto {
  @IsMongoId()
  peerId: string;
}

export class AttachmentDto {
  // только наши файлы чата: произвольную ссылку в сообщение подсунуть нельзя
  @IsString()
  @Matches(/^\/chat\/files\/[a-f0-9]{24}_[A-Za-z0-9-]+\.[a-z0-9]{2,5}$/, { message: 'Недопустимая ссылка на вложение' })
  url: string;

  @IsString()
  @MaxLength(200)
  fileName: string;

  @IsInt()
  @Min(0)
  fileSize: number;

  @IsString()
  @MaxLength(100)
  mimeType: string;
}

export class SendMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  text?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => AttachmentDto)
  attachments?: AttachmentDto[];
}
