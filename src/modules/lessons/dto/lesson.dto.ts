import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { BlockType } from '../../../schemas/lesson.schema';

export class ContentBlockDto {
  /**
   * Id уже сохранённого блока. Клиент присылает блоки в том же виде, в каком
   * получил их с сервера, а Mongoose добавляет поддокументам _id. Без этого
   * поля ValidationPipe с forbidNonWhitelisted отклонял любое сохранение
   * урока, у которого блоки уже есть в базе: урок создавался, но после
   * перезагрузки страницы переставал сохраняться совсем.
   */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsMongoId()
  _id?: string;

  @ApiProperty({ enum: BlockType })
  @IsEnum(BlockType)
  type: BlockType;

  @ApiProperty({ default: 0 })
  @IsOptional()
  @IsInt()
  order?: number;

  @ApiProperty({ required: false, description: 'текст блока или подпись к файлу' })
  @IsOptional()
  @IsString()
  content?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  url?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  fileName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  fileSize?: number;

  @ApiProperty({ required: false, description: 'превью для VIDEO по внешней ссылке' })
  @IsOptional()
  @IsString()
  thumbnailUrl?: string;
}

export class CreateLessonDto {
  @ApiProperty()
  @IsMongoId()
  topicId: string;

  @ApiProperty()
  @IsString()
  @MinLength(1, { message: 'Название урока не может быть пустым' })
  title: string;

  @ApiProperty({ required: false, description: 'по умолчанию — в конец списка' })
  @IsOptional()
  @IsInt()
  orderIndex?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  summary?: string;

  @ApiProperty({ type: [ContentBlockDto], required: false })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ContentBlockDto)
  blocks?: ContentBlockDto[];

  @ApiProperty({ required: false, default: false })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateLessonDto extends PartialType(CreateLessonDto) {}

export class ReorderLessonsDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty()
  @IsMongoId({ each: true })
  ids: string[];
}
