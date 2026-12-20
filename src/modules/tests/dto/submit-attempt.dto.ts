import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Allow, IsArray, IsMongoId, ValidateNested } from 'class-validator';

export class AnswerInputDto {
  @ApiProperty()
  @IsMongoId()
  questionId: string;

  // string | number | string[] | Record<string,string> — зависит от типа вопроса,
  // поэтому намеренно без строгой типизации на уровне DTO.
  //
  // @Allow() здесь не декорация: глобальный ValidationPipe стоит с whitelist и
  // forbidNonWhitelisted, а такой пайп считает лишним любое поле, у которого нет
  // ни одного декоратора валидации. Без этой строки сдача теста отвечала 400
  // «property response should not exist» — то есть не работала ни разу.
  @ApiProperty()
  @Allow()
  response: unknown;
}

export class SubmitAttemptDto {
  @ApiProperty()
  @IsMongoId()
  attemptId: string;

  @ApiProperty({ type: [AnswerInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AnswerInputDto)
  answers: AnswerInputDto[];
}

export class GradeEssayDto {
  @ApiProperty()
  @IsMongoId()
  questionId: string;

  @ApiProperty()
  pointsAwarded: number;

  @ApiProperty({ required: false })
  teacherComment?: string;
}
