import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type ScheduleEventDocument = ScheduleEvent & Document;

@Schema({ timestamps: false })
export class ScheduleEvent {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  teacherId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Group', default: null, index: true })
  groupId: Types.ObjectId | null;

  @Prop({ type: String, required: true, trim: true })
  title: string;

  @Prop({ type: Date, required: true, index: true })
  startAt: Date;

  @Prop({ type: Date, required: true })
  endAt: Date;

  @Prop({ type: String, default: null })
  locationOrLink: string | null;

  // простая строка ('weekly', 'biweekly') или RRULE — интерпретация на фронте
  @Prop({ type: String, default: null })
  recurrenceRule: string | null;
}

export const ScheduleEventSchema = SchemaFactory.createForClass(ScheduleEvent);

ScheduleEventSchema.index({ teacherId: 1, startAt: 1 });
