import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum TopicProgressStatus {
  LOCKED = 'LOCKED',
  AVAILABLE = 'AVAILABLE',
  IN_PROGRESS = 'IN_PROGRESS',
  MASTERED = 'MASTERED',
}

export type TopicProgressDocument = TopicProgress & Document;

@Schema({ timestamps: { createdAt: false, updatedAt: true } })
export class TopicProgress {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  studentId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Topic', required: true })
  topicId: Types.ObjectId;

  @Prop({ type: String, enum: TopicProgressStatus, required: true, default: TopicProgressStatus.LOCKED })
  status: TopicProgressStatus;

  @Prop({ type: Number, default: null })
  masteryScore: number | null;

  updatedAt: Date;
}

export const TopicProgressSchema = SchemaFactory.createForClass(TopicProgress);

TopicProgressSchema.index({ studentId: 1, topicId: 1 }, { unique: true });
