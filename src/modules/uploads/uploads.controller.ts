import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { mkdirSync } from 'fs';
import { randomUUID } from 'crypto';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../schemas/user.schema';

// В контейнере путь задаётся переменной и указывает на том; локально по
// умолчанию пишем рядом с проектом — иначе API не стартует вне Docker.
const UPLOAD_DIR = process.env.UPLOAD_DIR ?? join(process.cwd(), 'uploads');
const MAX_SIZE_MB = 80;

// multer не создаёт каталог назначения сам и падает при первом запросе
mkdirSync(UPLOAD_DIR, { recursive: true });

// Список разрешённых типов, а не запрещённых: чёрный список всегда неполон,
// и через него в итоге проезжает то, что раздаётся с нашего домена.
const ALLOWED_EXT = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.txt', '.csv',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg',
  '.mp4', '.webm', '.mp3', '.m4a', '.ogg',
  '.zip',
]);

// Вложения к ответу ученика: фото тетради, документ, запись голоса (устная
// часть). Отдельный, узкий список: ученику незачем грузить архивы и видео.
const ANSWER_EXT = new Set([
  '.pdf', '.doc', '.docx', '.png', '.jpg', '.jpeg', '.webp', '.heic',
  '.mp3', '.m4a', '.ogg', '.oga', '.opus', '.webm', '.wav', '.aac',
]);
const ANSWER_MAX_MB = 25;

const storage = diskStorage({
  destination: UPLOAD_DIR,
  filename: (_req, file, cb) => {
    cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`);
  },
});

const describe = (file: Express.Multer.File) => ({
  url: `/uploads/${file.filename}`,
  // Имя в кодировке latin1 — обычное поведение multipart; возвращаем читаемое
  fileName: Buffer.from(file.originalname, 'latin1').toString('utf8'),
  fileSize: file.size,
  mimeType: file.mimetype,
});

@ApiTags('uploads')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('uploads')
export class UploadsController {
  @Post()
  @Roles(UserRole.ADMIN, UserRole.TEACHER)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: UPLOAD_DIR,
        filename: (_req, file, cb) => {
          // Имя генерируем сами: исходное может содержать путь, юникод-обходы
          // или совпасть с чужим файлом. Оригинал возвращаем отдельным полем.
          cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`);
        },
      }),
      limits: { fileSize: MAX_SIZE_MB * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase();
        if (!ALLOWED_EXT.has(ext)) {
          return cb(new BadRequestException(`Тип файла ${ext || 'без расширения'} не разрешён`), false);
        }
        cb(null, true);
      },
    }),
  )
  upload(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Файл не получен');
    return describe(file);
  }

  /** Вложение к ответу в тесте: доступно и ученику. */
  @Post('answer')
  @Roles(UserRole.ADMIN, UserRole.TEACHER, UserRole.STUDENT)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage,
      limits: { fileSize: ANSWER_MAX_MB * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase();
        if (!ANSWER_EXT.has(ext)) {
          return cb(new BadRequestException(`К ответу можно прикрепить фото, PDF, Word или аудио, а не ${ext || 'файл без расширения'}`), false);
        }
        cb(null, true);
      },
    }),
  )
  uploadAnswer(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Файл не получен');
    return describe(file);
  }
}
