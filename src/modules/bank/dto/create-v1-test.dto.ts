import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsInt, IsObject, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';

export class V1TestSettingsDto {
  @ApiProperty({ default: 30, required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(300)
  time_limit_minutes?: number;

  @ApiProperty({ default: 30, required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(300)
  timeLimitMinutes?: number;

  @ApiProperty({ default: true, required: false })
  @IsOptional()
  @IsBoolean()
  shuffle?: boolean;

  @ApiProperty({ default: false, required: false })
  @IsOptional()
  @IsBoolean()
  showAnswersImmediately?: boolean;
}

export class CreateV1TestDto {
  @ApiProperty({ required: false, description: 'Пользовательский или сгенерированный ID теста' })
  @IsOptional()
  @IsString()
  test_id?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  testId?: string;

  @ApiProperty({ required: true, example: 'Вариант ЕГЭ по математике №1' })
  @IsString()
  title: string;

  @ApiProperty({ required: false, example: 'Математика' })
  @IsOptional()
  @IsString()
  subject?: string;

  @ApiProperty({ required: false, description: 'ID курса для привязки' })
  @IsOptional()
  @IsString()
  course_id?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  courseId?: string;

  @ApiProperty({ required: false, description: 'ID урока для привязки' })
  @IsOptional()
  @IsString()
  lesson_id?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  lessonId?: string;

  @ApiProperty({ type: V1TestSettingsDto, required: false })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => V1TestSettingsDto)
  settings?: V1TestSettingsDto;

  @ApiProperty({ type: Array, required: true, description: 'Массив заданий теста' })
  @IsArray()
  tasks: any[];
}
