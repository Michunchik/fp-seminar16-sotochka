import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { refMatch } from '../../common/ref-match';
import { Group, GroupDocument } from '../../schemas/group.schema';
import { ScheduleEvent, ScheduleEventDocument } from '../../schemas/schedule-event.schema';
import { UserDocument, UserRole } from '../../schemas/user.schema';
import { CreateScheduleEventDto, UpdateScheduleEventDto } from './dto/schedule-event.dto';

@Injectable()
export class ScheduleService {
  constructor(
    @InjectModel(ScheduleEvent.name) private eventModel: Model<ScheduleEventDocument>,
    @InjectModel(Group.name) private groupModel: Model<GroupDocument>,
  ) {}

  create(dto: CreateScheduleEventDto, user: UserDocument) {
    // учитель создаёт занятия только от своего имени, админ — от любого
    const teacherId = user.role === UserRole.ADMIN ? (dto.teacherId ?? user._id) : user._id;
    return this.eventModel.create({ ...dto, teacherId });
  }

  async findAll(user: UserDocument, teacherId?: string, from?: string, to?: string) {
    const filter: Record<string, unknown> = {};
    if (teacherId) filter.teacherId = refMatch(teacherId);
    if (from || to) {
      filter.startAt = {
        ...(from ? { $gte: new Date(from) } : {}),
        ...(to ? { $lte: new Date(to) } : {}),
      };
    }

    // Ученик видит занятия своих групп и общешкольные события без группы.
    // Раньше в его расписание попадали занятия всех групп школы разом.
    if (user.role === UserRole.STUDENT) {
      const groups = await this.groupModel
        .find({ students: refMatch(user._id.toString()) })
        .select('_id')
        .lean()
        .exec();
      filter.$or = [{ groupId: refMatch(groups.map((g) => g._id)) }, { groupId: null }];
    }

    return this.eventModel
      .find(filter)
      .populate('teacherId', 'fullName')
      .populate('groupId', 'name')
      .sort({ startAt: 1 })
      .exec();
  }

  /** Чужое занятие учитель менять не может — только админ (раньше проверки не было). */
  private async assertCanManage(id: string, user: UserDocument) {
    const event = await this.eventModel.findById(id).select('teacherId').lean().exec();
    if (!event) throw new NotFoundException('Событие не найдено');
    if (user.role !== UserRole.ADMIN && String(event.teacherId) !== String(user._id)) {
      throw new ForbiddenException('Это занятие другого преподавателя');
    }
  }

  async update(id: string, dto: UpdateScheduleEventDto, user: UserDocument) {
    await this.assertCanManage(id, user);
    // передать своё занятие другому учитель тоже не может
    const patch = user.role === UserRole.ADMIN ? dto : { ...dto, teacherId: undefined };
    const event = await this.eventModel.findByIdAndUpdate(id, patch, { new: true }).exec();
    if (!event) throw new NotFoundException('Событие не найдено');
    return event;
  }

  async remove(id: string, user: UserDocument) {
    await this.assertCanManage(id, user);
    const result = await this.eventModel.findByIdAndDelete(id).exec();
    if (!result) throw new NotFoundException('Событие не найдено');
    return { deleted: true };
  }
}
