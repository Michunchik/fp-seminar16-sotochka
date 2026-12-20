import { ApiProperty, PartialType } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsInt,
  IsMongoId,
  Max,
  Min,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateHomeworkDto {
  @ApiProperty({ description: 'Кому выдано. Хотя бы один ученик', type: [String] })
  @IsArray()
  @ArrayNotEmpty({ message: 'Выберите хотя бы одного ученика' })
  @IsMongoId({ each: true })
  studentIds: string[];

  @ApiProperty()
  @IsString()
  @MaxLength(200, { message: 'Название до 200 символов' })
  title: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(5000, { message: 'Описание до 5000 символов' })
  description?: string;

  // Урок необязателен: занятия идут в Telegram, а курсы наполнены не по всем
  // предметам — требовать урок значило бы запрещать выдавать домашнее там,
  // где курса ещё нет.
  @ApiProperty({ required: false, description: 'Урок курса, если задание к нему' })
  @IsOptional()
  @IsMongoId()
  lessonId?: string;

  @ApiProperty({ required: false, description: 'Тест платформы (курса), прикреплённый к заданию' })
  @IsOptional()
  @IsMongoId()
  testId?: string;

  @ApiProperty({ required: false, description: 'Свой вариант из тренажёра (testId вида "t_xxx"), прикреплённый к заданию' })
  @IsOptional()
  @IsString()
  snapshotId?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsDateString()
  dueDate?: string;
}

export class UpdateHomeworkDto extends PartialType(CreateHomeworkDto) {}

export class SubmitHomeworkDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  fileUrl?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  textContent?: string;
}

export class GradeHomeworkDto {
  @ApiProperty()
  @IsMongoId()
  studentId: string;

  @ApiProperty({ description: 'Школьная оценка 2-5' })
  @IsInt({ message: 'Оценка - целое число от 2 до 5' })
  @Min(2, { message: 'Оценка не ниже 2' })
  @Max(5, { message: 'Оценка не выше 5' })
  grade: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  teacherComment?: string;
}

/** Тело оценки по адресу /homework/:id/submissions/:studentId (студент берётся из пути). */
export class GradeSubmissionDto {
  @ApiProperty({ description: 'Школьная оценка 2-5' })
  @IsInt({ message: 'Оценка - целое число от 2 до 5' })
  @Min(2, { message: 'Оценка не ниже 2' })
  @Max(5, { message: 'Оценка не выше 5' })
  grade: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'Комментарий до 2000 символов' })
  teacherComment?: string;
}
