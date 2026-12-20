import { ArrayMaxSize, IsArray, IsBoolean, IsMongoId, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class CreateBoardDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsMongoId({ each: true })
  studentIds?: string[];

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  lessonDate?: string;
}

export class UpdateBoardDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsMongoId({ each: true })
  studentIds?: string[];

  @IsOptional()
  @IsBoolean()
  studentsCanEdit?: boolean;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}
