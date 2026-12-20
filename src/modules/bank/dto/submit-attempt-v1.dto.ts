import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsNumber, IsOptional, IsString } from 'class-validator';

export class SubmitAttemptAnswerDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  taskId?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  task_id?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  answer?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  response?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  spent_time_seconds?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  spentTimeSeconds?: number;
}

export class SubmitAttemptV1Dto {
  @ApiProperty({ required: false, description: 'ID теста' })
  @IsOptional()
  @IsString()
  test_id?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  testId?: string;

  // Принимается ради совместимости со старыми клиентами, но не учитывается:
  // автор попытки берётся только из токена (см. BankService.saveTestAttempt).
  @ApiProperty({ required: false, description: 'Устарело, не учитывается: автор берётся из токена' })
  @IsOptional()
  @IsString()
  user_id?: string;

  @ApiProperty({ required: false, description: 'Устарело, не учитывается: автор берётся из токена' })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  student_name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  studentName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  course_id?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  courseId?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  lesson_id?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  lessonId?: string;

  @ApiProperty({ required: false, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  score?: number;

  @ApiProperty({ required: false, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  max_score?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  maxScore?: number;

  @ApiProperty({ required: false, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  percentage?: number;

  @ApiProperty({ required: false, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  spent_time_seconds?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  spentTimeSeconds?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsArray()
  answers?: SubmitAttemptAnswerDto[];

  @ApiProperty({ required: false })
  @IsOptional()
  @IsArray()
  failures?: any[];

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  hash?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  user_answers?: any;

  @ApiProperty({ required: false })
  @IsOptional()
  userAnswers?: any;

  @ApiProperty({ required: false })
  @IsOptional()
  detailed_answers?: any;

  @ApiProperty({ required: false })
  @IsOptional()
  detailedAnswers?: any;
}
