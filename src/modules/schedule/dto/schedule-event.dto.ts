import { ApiProperty, PartialType } from '@nestjs/swagger';
import { IsDateString, IsMongoId, IsOptional, IsString } from 'class-validator';

export class CreateScheduleEventDto {
  @ApiProperty({ required: false, description: 'admin может создавать события за учителя' })
  @IsOptional()
  @IsMongoId()
  teacherId?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsMongoId()
  groupId?: string;

  @ApiProperty()
  @IsString()
  title: string;

  @ApiProperty()
  @IsDateString()
  startAt: string;

  @ApiProperty()
  @IsDateString()
  endAt: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  locationOrLink?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  recurrenceRule?: string;
}

export class UpdateScheduleEventDto extends PartialType(CreateScheduleEventDto) {}
