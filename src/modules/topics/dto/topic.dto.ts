import { ApiProperty, PartialType } from '@nestjs/swagger';
import { ArrayNotEmpty, IsArray, IsInt, IsMongoId, IsOptional, IsString, MinLength } from 'class-validator';

export class CreateTopicDto {
  @ApiProperty()
  @IsMongoId()
  courseId: string;

  @ApiProperty({ required: false, description: 'Родительская тема — тогда это подтема' })
  @IsOptional()
  @IsMongoId()
  parentId?: string;

  @ApiProperty()
  @IsString()
  @MinLength(1, { message: 'Название темы не может быть пустым' })
  title: string;

  @ApiProperty({ required: false, description: 'по умолчанию — в конец списка' })
  @IsOptional()
  @IsInt()
  orderIndex?: number;

  @ApiProperty({ type: [String], required: false, description: 'Id тем-предпосылок (граф зависимостей)' })
  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  dependencies?: string[];
}

export class UpdateTopicDto extends PartialType(CreateTopicDto) {}

export class ReorderDto {
  @ApiProperty({ type: [String], description: 'Id в новом порядке' })
  @IsArray()
  @ArrayNotEmpty()
  @IsMongoId({ each: true })
  ids: string[];
}
