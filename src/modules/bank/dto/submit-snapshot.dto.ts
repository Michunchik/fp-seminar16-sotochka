import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayNotEmpty, IsArray, IsInt, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { SubmittedAnswerDto } from './check-answers.dto';

export class SubmitSnapshotDto {
  @ApiProperty({ example: 'Иван Иванов', required: false })
  @IsOptional()
  @IsString()
  studentName?: string;

  @ApiProperty({ example: 450, description: 'Затраченное время в секундах', required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  spentTimeSeconds?: number;

  @ApiProperty({ type: [SubmittedAnswerDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => SubmittedAnswerDto)
  answers: SubmittedAnswerDto[];
}
