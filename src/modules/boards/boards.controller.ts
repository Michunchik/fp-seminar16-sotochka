import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync } from 'fs';
import { unlink, writeFile } from 'fs/promises';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { BoardsService } from './boards.service';
import { CreateBoardDto, UpdateBoardDto } from './dto/board.dto';

// Файлы досок (картинки, страницы PDF, формулы) — отдельный том, nginx его не
// видит: на досках бывают фото тетрадей учеников, поэтому отдаём только
// участникам доски, как вложения чата. Имя файла начинается с id доски.
const BOARD_DIR = process.env.BOARD_DIR ?? join(process.cwd(), 'private', 'boards');
mkdirSync(BOARD_DIR, { recursive: true });

const BOARD_MAX_MB = 15;
const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

@ApiTags('boards')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('boards')
export class BoardsController {
  constructor(private readonly boards: BoardsService) {}

  @Get()
  list(@CurrentUser() user: UserDocument, @Query('archived') archived?: string) {
    return this.boards.list(user, archived === '1' || archived === 'true');
  }

  @Get('candidates')
  @Roles(UserRole.TEACHER, UserRole.ADMIN)
  candidates(@CurrentUser() user: UserDocument) {
    return this.boards.candidates(user);
  }

  @Post()
  @Roles(UserRole.TEACHER, UserRole.ADMIN)
  create(@CurrentUser() user: UserDocument, @Body() dto: CreateBoardDto) {
    return this.boards.create(user, dto);
  }

  @Get(':id')
  get(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.boards.get(user, id);
  }

  /** Проверка прав для сервиса board-sync: он приходит сюда с токеном пользователя. */
  @Get(':id/access')
  access(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.boards.access(user, id);
  }

  @Patch(':id')
  update(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: UpdateBoardDto) {
    return this.boards.update(user, id, dto);
  }

  /** Позвать учеников на доску: уведомление со ссылкой. */
  @Post(':id/call')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  call(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.boards.call(user, id);
  }

  /** Кто как решил тест, положенный на доску. Только учителю доски. */
  @Get(':id/tests/:testId/results')
  @Roles(UserRole.TEACHER, UserRole.ADMIN)
  testResults(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
    @Param('testId') testId: string,
    @Query('since') since?: string,
  ) {
    return this.boards.testResults(user, id, testId, since);
  }

  @Get(':id/files/:name')
  async file(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
    @Param('name') name: string,
    @Res() res: Response,
  ) {
    if (!/^[a-f0-9]{24}_[A-Za-z0-9-]+\.[a-z0-9]{2,5}$/.test(name) || !name.startsWith(`${id}_`)) {
      throw new NotFoundException('Файл не найден');
    }
    await this.boards.assertAccess(user, id, 'read');
    const path = join(BOARD_DIR, name);
    if (!existsSync(path)) throw new NotFoundException('Файл не найден');

    res.setHeader('Content-Type', MIME[extname(name).toLowerCase()] ?? 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // SVG формул может прийти и от злоумышленника: в sandbox скрипты не исполнятся
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    // имя файла уникальное и неизменное — кэшировать можно надолго
    res.setHeader('Cache-Control', 'private, max-age=2592000, immutable');
    res.sendFile(path);
  }

  /**
   * Картинка к заданию из банка (чертёж с sdamgia/ФИПИ) — в файлы доски.
   * Браузер сам её не возьмёт: чужой сайт не разрешает читать картинку
   * скриптом, а без этого задание не положить на холст. Берём только с
   * сайтов банка заданий — иначе это был бы прокси на любой адрес.
   */
  @Post(':id/files/from-url')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async fromUrl(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() body: { url?: string }) {
    await this.boards.assertAccess(user, id, 'write');
    const { data, ext } = await fetchBankImage(String(body?.url ?? ''));
    const name = `${id}_${randomUUID()}${ext}`;
    await writeFile(join(BOARD_DIR, name), data);
    return { url: `/boards/${id}/files/${name}`, mimeType: MIME[ext], size: data.length };
  }

  @Post(':id/files')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: BOARD_DIR,
        filename: (req, file, cb) => {
          const id = String((req as Request).params.id);
          cb(null, `${id}_${randomUUID()}${extname(file.originalname).toLowerCase()}`);
        },
      }),
      limits: { fileSize: BOARD_MAX_MB * 1024 * 1024 },
      fileFilter: (req, file, cb) => {
        if (!Types.ObjectId.isValid(String((req as Request).params.id))) {
          return cb(new NotFoundException('Доска не найдена'), false);
        }
        const ext = extname(file.originalname).toLowerCase();
        if (!MIME[ext]) return cb(new BadRequestException(`Тип файла ${ext || 'без расширения'} не разрешён`), false);
        cb(null, true);
      },
    }),
  )
  async upload(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('Файл не получен');
    try {
      await this.boards.assertAccess(user, id, 'write');
    } catch (e) {
      // файл уже на диске — без прав он не нужен
      await unlink(file.path).catch(() => undefined);
      throw e;
    }
    return {
      url: `/boards/${id}/files/${file.filename}`,
      mimeType: MIME[extname(file.filename)] ?? file.mimetype,
      size: file.size,
    };
  }
}

// откуда в банке заданий берутся чертежи (проверено по всем bank_tasks 03.12.2026)
const BANK_HOSTS = [/(^|\.)sdamgia\.ru$/, /(^|\.)fipi\.ru$/, /(^|\.)math100\.ru$/, /(^|\.)reshuege\.ru$/];
const TYPE_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
};

/** Скачать картинку с сайта банка заданий: только https/http, только эти сайты, до 5 МБ. */
async function fetchBankImage(raw: string): Promise<{ data: Buffer; ext: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestException('Неверный адрес картинки');
  }
  // редиректы проверяем сами: иначе сайт мог бы увести запрос на внутренний адрес
  for (let hop = 0; hop < 4; hop++) {
    if (!/^https?:$/.test(url.protocol) || !BANK_HOSTS.some((re) => re.test(url.hostname))) {
      throw new BadRequestException('Картинки берём только с сайтов банка заданий');
    }
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res) throw new BadRequestException('Сайт с картинкой не ответил');
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url);
      continue;
    }
    if (!res.ok) throw new BadRequestException('Картинку не удалось скачать');
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const ext = TYPE_EXT[type];
    if (!ext) throw new BadRequestException('По ссылке не картинка');
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > 5 * 1024 * 1024) throw new BadRequestException('Картинка больше 5 МБ');
    return { data, ext };
  }
  throw new BadRequestException('Слишком много перенаправлений');
}
