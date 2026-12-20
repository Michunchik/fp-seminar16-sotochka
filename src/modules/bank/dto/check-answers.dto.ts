import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayNotEmpty, IsArray, IsString, ValidateNested } from 'class-validator';

export class SubmittedAnswerDto {
  @ApiProperty({ example: 'fipi:6D1598' })
  @IsString()
  taskId: string;

  @ApiProperty({ example: '120' })
  @IsString()
  response: string;
}

export class CheckAnswersDto {
  @ApiProperty({ type: [SubmittedAnswerDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => SubmittedAnswerDto)
  answers: SubmittedAnswerDto[];
}
