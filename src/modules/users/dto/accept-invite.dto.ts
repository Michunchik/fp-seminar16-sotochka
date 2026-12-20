import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsMongoId, IsOptional, IsString } from 'class-validator';

export class AcceptInviteDto {
  @ApiProperty({ description: 'ObjectId преподавателя' })
  @IsMongoId({ message: 'teacherId должен быть валидным ObjectId' })
  teacherId: string;

  @ApiProperty({ isArray: true, description: 'Список предметов, по которым пригласил преподаватель' })
  @IsArray({ message: 'subjects должен быть массивом' })
  @IsString({ each: true, message: 'Каждый предмет должен быть строкой' })
  subjects: string[];

  @ApiProperty({ required: false, description: 'Подтверждение замены преподавателя, если по предмету уже был назначен другой' })
  @IsOptional()
  @IsBoolean()
  replace?: boolean;
}
