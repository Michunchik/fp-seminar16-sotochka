import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayNotEmpty, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { BankAnswerType } from '../../../schemas/bank-task.schema';

export class GenerateTestSettingsDto {
  @ApiProperty({ required: false, default: 30, minimum: 0, maximum: 300 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(300)
  timeLimitMinutes?: number;

  @ApiProperty({ required: false, default: true })
  @IsOptional()
  @IsBoolean()
  shuffle?: boolean;

  @ApiProperty({ required: false, default: false })
  @IsOptional()
  @IsBoolean()
  showAnswersImmediately?: boolean;
}

export class GenerateTestDto {
  @ApiProperty({ default: 10, minimum: 1, maximum: 200, required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  count?: number;

  @ApiProperty({ type: [String], required: false, description: 'Коды тем: ["2.1","2.10"]' })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  topicIds?: string[];

  @ApiProperty({ type: [String], required: false, description: 'ID конкретных выбранных заданий для ручной сборки' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  taskIds?: string[];

  @ApiProperty({ enum: BankAnswerType, required: false })
  @IsOptional()
  @IsEnum(BankAnswerType)
  answerType?: BankAnswerType;

  @ApiProperty({ required: false, description: 'Тип экзамена (ЕГЭ, ОГЭ, Другое)' })
  @IsOptional()
  @IsString()
  examType?: string;

  @ApiProperty({ required: false, description: 'Номер задания в ЕГЭ/ОГЭ (1–19 / 1–25)' })
  @IsOptional()
  @IsString()
  examTaskType?: string;

  @ApiProperty({ required: false, description: 'Брать только задания БЕЗ номера exam_task_type (кодификатор ФИПИ)' })
  @IsOptional()
  @IsBoolean()
  noExamTaskType?: boolean;

  @ApiProperty({ required: false, description: 'Уровень сложности (A, B, C)' })
  @IsOptional()
  @IsString()
  level?: string;

  @ApiProperty({ type: [String], required: false, description: 'Темы задания (мультивыбор или кодификатор ФИПИ)' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  themes?: string[];

  @ApiProperty({ required: false, example: 'Математика' })
  @IsOptional()
  @IsString()
  subject?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  settings?: GenerateTestSettingsDto;

  @ApiProperty({
    required: false,
    default: false,
    description:
      'Брать только задания с заполненным эталонным ответом.',
  })
  @IsOptional()
  @IsBoolean()
  requireAnswer?: boolean;
}
