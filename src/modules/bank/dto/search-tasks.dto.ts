import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class SearchTasksDto {
  @ApiProperty({ required: false, description: 'Тип экзамена (ЕГЭ, ОГЭ, Другое)' })
  @IsOptional()
  @IsString()
  exam_type?: string;

  @ApiProperty({ required: false, description: 'Номер задания в ЕГЭ/ОГЭ (1–19 / 1–25)' })
  @IsOptional()
  @IsString()
  exam_task_type?: string;

  @ApiProperty({ required: false, description: 'Искать только задания БЕЗ номера exam_task_type (кодификатор ФИПИ)' })
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  no_exam_task_type?: boolean;

  @ApiProperty({ required: false, description: 'Тема задания / кодификатор' })
  @IsOptional()
  @IsString()
  theme?: string;

  @ApiProperty({ required: false, description: 'Несколько тем (через запятую или массив)' })
  @IsOptional()
  themes?: string | string[];

  @ApiProperty({ required: false, description: 'Уровень сложности (A, B, C)' })
  @IsOptional()
  @IsString()
  level?: string;

  @ApiProperty({ required: false, description: 'Тип ответа (Краткий ответ / Развернутый ответ)' })
  @IsOptional()
  @IsString()
  answer_type?: string;

  @ApiProperty({ required: false, description: 'Предмет (Математика, Информатика...)' })
  @IsOptional()
  @IsString()
  subject?: string;

  @ApiProperty({ required: false, description: 'Текстовый поисковый запрос' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiProperty({ required: false, default: 30, description: 'Лимит выдачи' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number = 30;

  @ApiProperty({ required: false, default: 0, description: 'Смещение' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  skip?: number = 0;
}
