import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum SubmissionStatus {
  PENDING = 'PENDING',
  GRADED = 'GRADED',
}

export type HomeworkSubmissionDocument = HomeworkSubmission & Document;

@Schema({ timestamps: false })
export class HomeworkSubmission {
  @Prop({ type: Types.ObjectId, ref: 'Homework', required: true, index: true })
  homeworkId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  studentId: Types.ObjectId;

  @Prop({ type: String, default: null })
  fileUrl: string | null;

  @Prop({ type: String, default: null })
  textContent: string | null;

  // null - запись создана только оценкой преподавателя, ученик ничего не сдавал
  @Prop({ type: Date, default: null })
  submittedAt: Date | null;

  @Prop({ type: Number, default: null })
  grade: number | null;

  @Prop({ type: String, default: null })
  teacherComment: string | null;

  @Prop({ type: Date, default: null })
  gradedAt: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  gradedBy: Types.ObjectId | null;

  @Prop({ type: String, enum: SubmissionStatus, required: true, default: SubmissionStatus.PENDING })
  status: SubmissionStatus;
}

export const HomeworkSubmissionSchema = SchemaFactory.createForClass(HomeworkSubmission);

// не даём ученику сдать одно и то же ДЗ дважды параллельными документами
HomeworkSubmissionSchema.index({ homeworkId: 1, studentId: 1 }, { unique: true });
HomeworkSubmissionSchema.index({ studentId: 1, status: 1 });
