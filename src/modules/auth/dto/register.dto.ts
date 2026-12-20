import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ExamType } from '../../../schemas/user.schema';
import { Subject } from '../../../schemas/subject.enum';

/**
 * Регистрация одним экраном: имя, класс и предметы спрашиваем сразу — это
 * самообслуживаемая платформа, а не запись на занятие с куратором, уточнять
 * потом уже некому. Только email и пароль обязательны — остальное можно
 * дозаполнить в кабинете, если по какой-то причине форма их не спросила.
 */
export class RegisterDto {
  @ApiProperty()
  @IsEmail({}, { message: 'Введите корректный email' })
  email: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8, { message: 'Пароль от 8 символов' })
  // bcrypt всё равно считает только первые 72 байта, а строка без потолка —
  // это способ занять процесс хэшированием мегабайта на каждый запрос
  @MaxLength(200, { message: 'Пароль до 200 символов' })
  password: string;

  @ApiProperty({ required: false, description: 'по умолчанию — часть email до @' })
  @IsOptional()
  @IsString()
  @MaxLength(120, { message: 'Имя до 120 символов' })
  fullName?: string;

  /**
   * Ловушка для ботов: поле спрятано от глаз и не имеет подписи, человек его
   * не заполнит и не увидит. Автозаполнялки форм проходят по всем полям
   * подряд, поэтому непустое значение здесь — почти наверняка не человек.
   * Держим строкой в DTO, потому что глобальный ValidationPipe отвергает
   * незнакомые поля целиком и до проверки дело бы не дошло.
   */
  @ApiProperty({ required: false, description: 'служебное поле, должно быть пустым' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;

  @ApiProperty({ enum: ExamType, required: false, default: ExamType.EGE })
  @IsOptional()
  @IsEnum(ExamType)
  examType?: ExamType;

  @ApiProperty({ required: false, default: 11 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(11)
  gradeLevel?: number;

  @ApiProperty({ required: false, description: 'Регистрация по ссылке демо-доступа' })
  @IsOptional()
  @IsBoolean()
  isDemo?: boolean;

  @ApiProperty({ type: [String], enum: Subject, required: false, description: 'Предметы, интересующие ученика' })
  @IsOptional()
  @IsArray()
  @IsEnum(Subject, { each: true })
  interestedSubjects?: Subject[];

  @ApiProperty({ required: false, description: 'ID пригласившего преподавателя' })
  @IsOptional()
  @IsString()
  teacherId?: string;

  @ApiProperty({ required: false, description: 'Согласие с политикой обработки ПДн' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  agreedToPolicy?: string;

  @ApiProperty({ type: [String], required: false, description: 'Предметы преподавателя' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  teacherSubjects?: string[];

  @ApiProperty({ type: [String], required: false, description: 'Выбранные предметы' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subjects?: string[];

  @ApiProperty({ required: false, description: 'Подписанный токен автоактивации оплаченного счёта' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  payToken?: string;

  @ApiProperty({ required: false, description: 'Подписанный токен регистрации преподавателя из CRM/Дневника' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  teacherToken?: string;

  @ApiProperty({ required: false, description: 'Telegram ID пользователя для сквозной синхронизации' })
  @IsOptional()
  @IsString()
  telegramId?: string;

  @ApiProperty({ required: false, description: 'Telegram username' })
  @IsOptional()
  @IsString()
  telegramUsername?: string;

  @ApiProperty({ required: false, description: 'Номер телефона' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @ApiProperty({ required: false, enum: ['telegram', 'whatsapp', 'phone'], description: 'Как удобнее связаться' })
  @IsOptional()
  @IsIn(['telegram', 'whatsapp', 'phone'])
  contactMethod?: 'telegram' | 'whatsapp' | 'phone';
}

/** Профиль, который ученик дозаполняет в кабинете */
export class UpdateMeDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MinLength(2, { message: 'Имя от двух символов' })
  fullName?: string;

  @ApiProperty({ enum: ExamType, required: false })
  @IsOptional()
  @IsEnum(ExamType)
  examType?: ExamType;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(11)
  gradeLevel?: number;
}

/** Выбор курсов для демо-аккаунта — до 4 штук, один раз при первом входе (можно переизбрать) */
export class SetDemoCoursesDto {
  @ApiProperty({ type: [String], maxItems: 4 })
  @IsArray()
  @ArrayNotEmpty({ message: 'Выберите хотя бы один курс' })
  @ArrayMaxSize(4, { message: 'Демо-доступ даётся не более чем к 4 курсам' })
  @IsMongoId({ each: true })
  courseIds: string[];
}

/** Менеджер ведёт лид по воронке: статус, заметка, продление демо. */
export class UpdateLeadDto {
  @ApiProperty({ required: false, enum: ['demo', 'requested', 'in_progress', 'paid', 'lost'] })
  @IsOptional()
  @IsIn(['demo', 'requested', 'in_progress', 'paid', 'lost'])
  status?: 'demo' | 'requested' | 'in_progress' | 'paid' | 'lost';

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @ApiProperty({ required: false, description: 'Продлить демо на столько дней' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(14)
  extendDays?: number;
}
