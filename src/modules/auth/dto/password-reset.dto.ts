import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

export class ForgotPasswordDto {
  @ApiProperty()
  @IsEmail({}, { message: 'Введите корректный email' })
  email: string;
}

export class ResetPasswordDto {
  @ApiProperty({ description: 'Токен из ссылки в письме' })
  @IsString()
  // Длина токена известна и постоянна; ограничение сверху нужно, чтобы
  // мегабайтная строка не доходила до хэширования и сравнения с базой.
  @MinLength(20)
  @MaxLength(200)
  token: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8, { message: 'Пароль от 8 символов' })
  @MaxLength(200, { message: 'Пароль до 200 символов' })
  password: string;
}
