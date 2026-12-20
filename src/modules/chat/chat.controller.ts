import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  NotFoundException,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync } from 'fs';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { ChatService } from './chat.service';
import { CreateThreadDto, SendMessageDto } from './dto/chat.dto';

// Вложения чата лежат в отдельном каталоге (свой том, nginx его не видит) и
// отдаются только этим API после проверки, что человек — участник диалога.
// Имя файла начинается с id загрузившего: по нему видно, чей файл, и чужой
// в сообщение не прикрепить.
const CHAT_DIR = process.env.CHAT_DIR ?? join(process.cwd(), 'private', 'chat');
mkdirSync(CHAT_DIR, { recursive: true });

const CHAT_MAX_MB = 10;
const CHAT_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.doc', '.docx', '.txt']);

@ApiTags('chat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('chat')
export class ChatController {
  constructor(private chat: ChatService) {}

  @Get('contacts')
  contacts(@CurrentUser() user: UserDocument) {
    return this.chat.contacts(user);
  }

  @Get('threads')
  threads(@CurrentUser() user: UserDocument) {
    return this.chat.threads(user);
  }

  @Post('threads')
  @HttpCode(200)
  open(@CurrentUser() user: UserDocument, @Body() dto: CreateThreadDto) {
    return this.chat.openThread(user, dto.peerId);
  }

  /** Для значка в меню: сумма непрочитанных по всем диалогам. */
  @Get('unread-count')
  async unread(@CurrentUser() user: UserDocument) {
    return { count: await this.chat.unreadTotal(user) };
  }

  @Get('threads/:id/messages')
  messages(@CurrentUser() user: UserDocument, @Param('id') id: string, @Query('before') before?: string) {
    return this.chat.messages(user, id, before);
  }

  // имя throttler'а — default: иначе декоратор молча не применяется
  @Post('threads/:id/messages')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  send(@CurrentUser() user: UserDocument, @Param('id') id: string, @Body() dto: SendMessageDto) {
    return this.chat.send(user, id, dto);
  }

  @Post('threads/:id/read')
  @HttpCode(200)
  read(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.chat.markRead(user, id);
  }

  // ===== Администратор: обзор переписки, только чтение =====

  @Get('admin/threads')
  @Roles(UserRole.ADMIN)
  adminThreads(@CurrentUser() user: UserDocument, @Query('q') q?: string) {
    return this.chat.adminThreads(user, q);
  }

  @Get('admin/threads/:id/messages')
  @Roles(UserRole.ADMIN)
  adminMessages(@CurrentUser() user: UserDocument, @Param('id') id: string, @Query('before') before?: string) {
    return this.chat.adminMessages(user, id, before);
  }

  /**
   * Файл вложения. Чужому — 404, а не 403: по ответу нельзя проверить, есть ли
   * такой файл. Отдаётся без исполнения и встраивания (CSP sandbox, nosniff).
   */
  @Get('files/:name')
  async file(@CurrentUser() user: UserDocument, @Param('name') name: string, @Res() res: Response) {
    if (!/^[a-f0-9]{24}_[A-Za-z0-9-]+\.[a-z0-9]{2,5}$/.test(name)) throw new NotFoundException('Файл не найден');
    if (!(await this.chat.canReadFile(user, name))) throw new NotFoundException('Файл не найден');
    const path = join(CHAT_DIR, name);
    if (!existsSync(path)) throw new NotFoundException('Файл не найден');

    const ext = extname(name).toLowerCase();
    const inline: Record<string, string> = {
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
      '.gif': 'image/gif', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
    };
    res.setHeader('Content-Type', inline[ext] ?? 'application/octet-stream');
    // документы Word скачиваются, картинки и PDF показываются
    res.setHeader('Content-Disposition', inline[ext] ? 'inline' : 'attachment');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(path);
  }

  @Post('attachments')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: CHAT_DIR,
        filename: (req, file, cb) => {
          const uid = String((req as Request & { user?: UserDocument }).user?._id);
          cb(null, `${uid}_${randomUUID()}${extname(file.originalname).toLowerCase()}`);
        },
      }),
      limits: { fileSize: CHAT_MAX_MB * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase();
        if (!CHAT_EXT.has(ext)) return cb(new BadRequestException(`Тип файла ${ext || 'без расширения'} не разрешён`), false);
        cb(null, true);
      },
    }),
  )
  async attach(@CurrentUser() user: UserDocument, @Req() _req: Request, @UploadedFile() file: Express.Multer.File) {
    // загружать вложения могут только участники чата — то же условие, что и для сообщений
    this.chat.assertParticipant(user);
    if (!file) throw new BadRequestException('Файл не получен');
    return {
      url: `/chat/files/${file.filename}`,
      fileName: Buffer.from(file.originalname, 'latin1').toString('utf8'),
      fileSize: file.size,
      mimeType: file.mimetype,
    };
  }
}
