import { ApiProperty, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
import { Subject } from '../../../schemas/subject.enum';

export class CreateCourseDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  title: string;

  @ApiProperty({ enum: Subject })
  @IsEnum(Subject, { message: 'Предмет должен быть из справочника школы' })
  subject: Subject;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ required: false, default: false })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateCourseDto extends PartialType(CreateCourseDto) {}
