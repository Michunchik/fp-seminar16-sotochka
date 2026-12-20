import { ApiProperty, PartialType } from '@nestjs/swagger';
import { IsArray, IsEnum, IsInt, IsMongoId, IsOptional, IsString } from 'class-validator';
import { ExamType } from '../../../schemas/user.schema';

export class CreateGroupDto {
  @ApiProperty()
  @IsString()
  name: string;

  @ApiProperty()
  @IsMongoId()
  teacherId: string;

  @ApiProperty({ enum: ExamType })
  @IsEnum(ExamType)
  examType: ExamType;

  @ApiProperty()
  @IsInt()
  cohortYear: number;

  @ApiProperty({ type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  students?: string[];
}

export class UpdateGroupDto extends PartialType(CreateGroupDto) {}

export class UpdateGroupMembersDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  students: string[];
}
