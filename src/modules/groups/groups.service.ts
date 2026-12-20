import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Group, GroupDocument } from '../../schemas/group.schema';
import { CreateGroupDto, UpdateGroupDto, UpdateGroupMembersDto } from './dto/group.dto';

@Injectable()
export class GroupsService {
  constructor(@InjectModel(Group.name) private groupModel: Model<GroupDocument>) {}

  create(dto: CreateGroupDto) {
    return this.groupModel.create(dto);
  }

  findAll(teacherId?: string) {
    const filter = teacherId ? { teacherId } : {};
    return this.groupModel
      .find(filter)
      .populate('teacherId', 'fullName')
      // studentProfile нужен, чтобы фронт (выдача ДЗ) мог отсеять демо-учеников,
      // не показывая их учителю как получателей — им ДЗ недоступно (см. HomeworkService.create)
      .populate('students', 'fullName email studentProfile')
      .sort({ createdAt: -1 })
      .exec();
  }

  async findOne(id: string) {
    const group = await this.groupModel
      .findById(id)
      .populate('teacherId', 'fullName')
      .populate('students', 'fullName email')
      .exec();
    if (!group) throw new NotFoundException('Группа не найдена');
    return group;
  }

  async update(id: string, dto: UpdateGroupDto) {
    const group = await this.groupModel.findByIdAndUpdate(id, dto, { new: true }).exec();
    if (!group) throw new NotFoundException('Группа не найдена');
    return group;
  }

  async setMembers(id: string, dto: UpdateGroupMembersDto) {
    const group = await this.groupModel.findByIdAndUpdate(id, { students: dto.students }, { new: true }).exec();
    if (!group) throw new NotFoundException('Группа не найдена');
    return group;
  }

  async remove(id: string) {
    const result = await this.groupModel.findByIdAndDelete(id).exec();
    if (!result) throw new NotFoundException('Группа не найдена');
    return { deleted: true };
  }
}
