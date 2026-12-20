import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  SupportTicket,
  SupportTicketDocument,
  TicketCategory,
  TicketStatus,
} from '../../schemas/support-ticket.schema';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { CreateTicketDto, ReplyTicketDto, UpdateTicketStatusDto } from './dto/support.dto';

const oid = (id: string | Types.ObjectId) => new Types.ObjectId(String(id));

@Injectable()
export class SupportService {
  constructor(
    @InjectModel(SupportTicket.name) private ticketModel: Model<SupportTicketDocument>,
  ) {}

  async create(user: UserDocument, dto: CreateTicketDto) {
    const ticket = await this.ticketModel.create({
      authorId: oid(user._id),
      authorName: user.fullName || user.email,
      authorRole: user.role,
      authorEmail: user.email,
      category: dto.category || TicketCategory.OTHER,
      title: dto.title.trim(),
      description: dto.description.trim(),
      attachments: dto.attachments || [],
      status: TicketStatus.NEW,
      adminNote: '',
      replies: [],
    });

    return ticket;
  }

  async getMyTickets(user: UserDocument) {
    return this.ticketModel
      .find({ authorId: oid(user._id) })
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(100)
      .lean()
      .exec();
  }

  async getById(user: UserDocument, id: string) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Обращение не найдено');
    const ticket = await this.ticketModel.findById(id).lean().exec();
    if (!ticket) throw new NotFoundException('Обращение не найдено');

    if (user.role !== UserRole.ADMIN && String(ticket.authorId) !== String(user._id)) {
      throw new ForbiddenException('Нет доступа к данному обращению');
    }

    return ticket;
  }

  async addReply(user: UserDocument, id: string, dto: ReplyTicketDto) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Обращение не найдено');
    const ticket = await this.ticketModel.findById(id).exec();
    if (!ticket) throw new NotFoundException('Обращение не найдено');

    const isAdmin = user.role === UserRole.ADMIN;
    if (!isAdmin && String(ticket.authorId) !== String(user._id)) {
      throw new ForbiddenException('Нет доступа к данному обращению');
    }

    const reply = {
      _id: new Types.ObjectId(),
      senderId: oid(user._id),
      senderName: isAdmin ? 'Администрация школы' : (user.fullName || user.email),
      senderRole: user.role,
      text: dto.text.trim(),
      attachments: (dto.attachments || []) as any,
      createdAt: new Date(),
    };

    ticket.replies.push(reply as any);

    // Если ответил администратор, переводим из 'new' в 'in_progress'
    if (isAdmin && ticket.status === TicketStatus.NEW) {
      ticket.status = TicketStatus.IN_PROGRESS;
    }

    ticket.updatedAt = new Date();
    await ticket.save();

    return ticket;
  }

  async adminGetAll(q?: { status?: string; category?: string }) {
    const filter: Record<string, unknown> = {};
    if (q?.status && Object.values(TicketStatus).includes(q.status as TicketStatus)) {
      filter.status = q.status;
    }
    if (q?.category && Object.values(TicketCategory).includes(q.category as TicketCategory)) {
      filter.category = q.category;
    }

    return this.ticketModel
      .find(filter)
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(300)
      .lean()
      .exec();
  }

  async adminUpdate(id: string, dto: UpdateTicketStatusDto) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Обращение не найдено');
    const ticket = await this.ticketModel.findById(id).exec();
    if (!ticket) throw new NotFoundException('Обращение не найдено');

    if (dto.status) ticket.status = dto.status;
    if (dto.adminNote !== undefined) ticket.adminNote = dto.adminNote;
    ticket.updatedAt = new Date();

    await ticket.save();
    return ticket;
  }
}
