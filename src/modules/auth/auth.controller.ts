import { Body, Controller, Get, HttpCode, Ip, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/password-reset.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserDocument } from '../../schemas/user.schema';

/**
 * Лимиты по адресу запроса — второй рубеж рядом с блокировкой учётной записи.
 * Блокировка останавливает подбор одного пароля, лимит по IP — перебор
 * множества учёток с одной машины, где по каждой из них счётчик промахов
 * так и не дорастёт до пяти.
 *
 * Ключ во всех декораторах — `default`, имя единственного ограничителя из
 * ThrottlerModule.forRoot. Имя здесь не подпись для читателя, а ссылка:
 * с выдуманным именем (`login`, `register`) декоратор молча ни к чему не
 * применяется, и на месте лимита остаётся общий потолок в 600 запросов.
 * Счётчики при этом всё равно раздельные — ключ хранилища включает
 * контроллер и метод, так что вход и регистрацию считает не один бюджет.
 */
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  @Get('teacher-info/:id')
  getTeacherInfo(@Param('id') id: string) {
    return this.authService.getTeacherInfo(id);
  }

  @Get('pay-token/:token')
  getPayTokenPreview(@Param('token') token: string) {
    return this.authService.getPayTokenPreview(token);
  }

  @Get('teacher-token/:token')
  getTeacherTokenPreview(@Param('token') token: string) {
    return this.authService.getTeacherTokenPreview(token);
  }

  // Регистраций с одного адреса за час. Класс, записывающийся с одного
  // школьного Wi-Fi, выходит в интернет через один IP — прежние пять
  // отсекали половину класса; тридцать проходят, ферма аккаунтов нет.
  @Post('register')
  @Throttle({ default: { limit: 30, ttl: 60 * 60 * 1000 } })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  /**
   * Вход. Общего лимита на запросы здесь нет намеренно: за одним адресом
   * сидит целый класс, и счёт всех обращений закрывал бы вход тем, кто
   * ничего не нарушал. Считаются только промахи — внутри сервиса, вместе с
   * блокировкой самой учётной записи.
   */
  @Post('login')
  login(@Body() dto: LoginDto, @Ip() ip: string) {
    return this.authService.login(dto, ip);
  }

  /** Ответ одинаков независимо от того, есть такой адрес или нет. */
  @Post('forgot-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60 * 60 * 1000 } })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto);
  }

  // Токен из письма длинный и случайный, но лимит нужен и здесь: без него
  // ссылку можно было бы перебирать, а не открывать.
  @Post('reset-password')
  @Throttle({ default: { limit: 10, ttl: 60 * 60 * 1000 } })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: UserDocument) {
    return {
      id: user._id.toString(),
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      studentProfile: user.studentProfile,
      teacherProfile: user.teacherProfile,
    };
  }
}
