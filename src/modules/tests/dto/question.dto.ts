import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { QuestionType } from '../../../schemas/test.schema';

export class QuestionOptionDto {
  @ApiProperty()
  @IsString()
  text: string;

  @ApiProperty({ required: false, description: 'SINGLE/MULTIPLE: правильный ли это вариант' })
  @IsOptional()
  @IsBoolean()
  isCorrect?: boolean;

  @ApiProperty({ required: false, description: 'MATCHING: ключ правой колонки для этого варианта' })
  @IsOptional()
  @IsString()
  matchKey?: string;
}

export class NumericAnswerDto {
  @ApiProperty()
  @IsNumber()
  correctValue: number;

  @ApiProperty({ default: 0 })
  @IsOptional()
  @IsNumber()
  tolerance?: number;
}

export class CreateQuestionDto {
  @ApiProperty({ enum: QuestionType })
  @IsEnum(QuestionType)
  type: QuestionType;

  @ApiProperty()
  @IsString()
  text: string;

  @ApiProperty({ default: 0 })
  @IsInt()
  orderIndex: number;

  @ApiProperty({ default: 1 })
  @IsInt()
  @Min(1)
  points: number;

  @ApiProperty({ type: [QuestionOptionDto], required: false })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuestionOptionDto)
  options?: QuestionOptionDto[];

  @ApiProperty({ type: NumericAnswerDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => NumericAnswerDto)
  numericAnswer?: NumericAnswerDto;
}
