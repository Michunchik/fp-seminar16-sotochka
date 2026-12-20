import { IsArray, IsBoolean, IsEmail, IsEnum, IsInt, IsMongoId, IsOptional, IsString, Min, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { UserRole, ExamType } from '../../../schemas/user.schema';
import { Subject } from '../../../schemas/subject.enum';

export class CreateUserDto {
  @ApiProperty()
  @IsEmail()
  email: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password: string;

  @ApiProperty()
  @IsString()
  fullName: string;

  @ApiProperty({ enum: UserRole })
  @IsEnum(UserRole)
  role: UserRole;

  @ApiProperty({ enum: ExamType, required: false })
  @IsOptional()
  @IsEnum(ExamType)
  examType?: ExamType;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  gradeLevel?: number;

  @ApiProperty({ required: false, description: 'ObjectId родителя, если известен' })
  @IsOptional()
  @IsString()
  parentId?: string;

  @ApiProperty({ enum: Subject, isArray: true, required: false, description: 'Предметы учителя' })
  @IsOptional()
  @IsArray()
  @IsEnum(Subject, { each: true })
  subjects?: Subject[];
}

export class UpdateTeacherSubjectsDto {
  @ApiProperty({ enum: Subject, isArray: true })
  @IsArray()
  @IsEnum(Subject, { each: true })
  subjects: Subject[];
}

export class UpdateAccessDto {
  @ApiProperty({ description: 'true — демо-аккаунт, false — полный доступ ко всему' })
  @IsBoolean()
  isDemo: boolean;

  @ApiProperty({
    required: false,
    description: 'При isDemo=false: true — доступ только к оплаченным курсам («по предметам»), иначе ко всем',
  })
  @IsOptional()
  @IsBoolean()
  restrictToCourses?: boolean;
}

export class GrantFullAccessDto {
  @ApiProperty({ enum: Subject, description: 'Предмет, по которому выдаётся полный доступ' })
  @IsEnum(Subject)
  subject: Subject;
}

export class SetStudentTeachersDto {
  @ApiProperty({ type: [String], description: 'Id учителей, за которыми закреплён ученик' })
  @IsArray()
  @IsMongoId({ each: true })
  teacherIds: string[];
}

export class UpdateUserRoleDto {
  @ApiProperty({ enum: UserRole })
  @IsEnum(UserRole, { message: 'Роль должна быть одной из: admin, teacher, student' })
  role: UserRole;

  @ApiProperty({
    enum: Subject,
    isArray: true,
    required: false,
    description: 'Предметы — если новая роль «учитель». Для остальных ролей игнорируются.',
  })
  @IsOptional()
  @IsArray()
  @IsEnum(Subject, { each: true })
  subjects?: Subject[];
}

export class UpdateStudentExamDto {
  @ApiProperty({ enum: ExamType, description: 'Экзамен ученика: EGE или OGE' })
  @IsEnum(ExamType)
  examType: ExamType;
}
