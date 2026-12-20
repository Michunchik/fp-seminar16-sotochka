import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsMongoId, IsOptional, IsString, MaxLength, Matches } from 'class-validator';

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class CreateSlotDto {
  @ApiProperty({ example: '2026-08-20' })
  @Matches(DATE, { message: 'Дата в формате ГГГГ-ММ-ДД' })
  date: string;

  @ApiProperty({ example: '14:00' })
  @Matches(TIME, { message: 'Время в формате ЧЧ:ММ' })
  startTime: string;

  @ApiProperty({ example: '15:00' })
  @Matches(TIME, { message: 'Время в формате ЧЧ:ММ' })
  endTime: string;

  @ApiProperty({ required: false, description: 'Разовое окно вместо еженедельного' })
  @IsOptional()
  @IsBoolean()
  once?: boolean;

  @ApiProperty({ required: false, enum: ['free', 'busy', 'lesson'] })
  @IsOptional()
  @IsIn(['free', 'busy', 'lesson'])
  status?: string;

  @ApiProperty({ required: false, description: 'Ученик из мини-приложения' })
  @IsOptional()
  @IsMongoId()
  studentId?: string;

  @ApiProperty({ required: false, description: 'Имя ученика строкой (без привязки к профилю)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  studentName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  subject?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  topic?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  homework?: string;
}

export class UpdateSlotDto {
  @ApiProperty({ required: false, enum: ['single', 'future'], description: 'Область правки времени' })
  @IsOptional()
  @IsIn(['single', 'future'])
  scope?: 'single' | 'future';

  @ApiProperty({ required: false })
  @IsOptional()
  @Matches(TIME, { message: 'Время в формате ЧЧ:ММ' })
  startTime?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @Matches(TIME, { message: 'Время в формате ЧЧ:ММ' })
  endTime?: string;

  @ApiProperty({ required: false, enum: ['free', 'busy', 'lesson'] })
  @IsOptional()
  @IsIn(['free', 'busy', 'lesson'])
  status?: string;

  // Пустая строка снимает ученика, поэтому не IsMongoId: тот отверг бы её.
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  studentId?: string;

  @ApiProperty({ required: false, description: 'Имя ученика строкой (без привязки к профилю)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  studentName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  subject?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  topic?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  homework?: string;
}

export class AdminCreateSlotDto extends CreateSlotDto {
  @ApiProperty({ description: 'ID преподавателя в Telegram (tgusers)' })
  @IsMongoId()
  teacherId: string;
}

export class AdminUpdateSlotDto extends UpdateSlotDto {
  @ApiProperty({ description: 'ID преподавателя в Telegram (tgusers)' })
  @IsMongoId()
  teacherId: string;
}
