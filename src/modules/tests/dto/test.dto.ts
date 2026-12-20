import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsEnum, IsInt, IsMongoId, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { TestType } from '../../../schemas/test.schema';
import { Subject } from '../../../schemas/subject.enum';
import { CreateQuestionDto } from './question.dto';

export class CreateTestDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsMongoId()
  lessonId?: string;

  @ApiProperty({
    enum: Subject,
    required: false,
    description: 'Если не указан и есть lessonId — берётся из курса урока',
  })
  @IsOptional()
  @IsEnum(Subject)
  subject?: Subject;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  timeLimitMinutes?: number;

  @ApiProperty({ default: 1 })
  @IsInt()
  @Min(1)
  maxAttempts: number;

  @ApiProperty({ enum: TestType })
  @IsEnum(TestType)
  type: TestType;

  @ApiProperty({ type: [CreateQuestionDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateQuestionDto)
  questions: CreateQuestionDto[];
}

export class UpdateTestDto extends PartialType(CreateTestDto) {}
