import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export enum TicketCategory {
  TECH_ERROR = 'tech_error',
  PAYMENT_PACKAGE = 'payment_package',
  FEATURE_REQUEST = 'feature_request',
  COMPLAINT = 'complaint',
  OTHER = 'other',
}

export enum TicketStatus {
  NEW = 'new',
  IN_PROGRESS = 'in_progress',
  RESOLVED = 'resolved',
}

@Schema({ _id: false })
export class TicketAttachment {
  @Prop({ type: String, required: true })
  url: string;

  @Prop({ type: String, default: '' })
  fileName: string;

  @Prop({ type: Number, default: 0 })
  fileSize: number;

  @Prop({ type: String, default: '' })
  mimeType: string;
}
export const TicketAttachmentSchema = SchemaFactory.createForClass(TicketAttachment);

@Schema({ timestamps: { createdAt: true, updatedAt: false } })
export class TicketReply {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  senderId: Types.ObjectId;

  @Prop({ type: String, required: true })
  senderName: string;

  @Prop({ type: String, required: true })
  senderRole: string;

  @Prop({ type: String, required: true, maxlength: 4000 })
  text: string;

  @Prop({ type: [TicketAttachmentSchema], default: [] })
  attachments: TicketAttachment[];

  createdAt: Date;
}
export const TicketReplySchema = SchemaFactory.createForClass(TicketReply);

@Schema({ collection: 'supporttickets', timestamps: true })
export class SupportTicket {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true })
  authorId: Types.ObjectId;

  @Prop({ type: String, required: true })
  authorName: string;

  @Prop({ type: String, required: true })
  authorRole: string;

  @Prop({ type: String, default: '' })
  authorEmail: string;

  @Prop({ type: String, enum: TicketCategory, default: TicketCategory.OTHER })
  category: TicketCategory;

  @Prop({ type: String, required: true, maxlength: 200 })
  title: string;

  @Prop({ type: String, required: true, maxlength: 4000 })
  description: string;

  @Prop({ type: [TicketAttachmentSchema], default: [] })
  attachments: TicketAttachment[];

  @Prop({ type: String, enum: TicketStatus, default: TicketStatus.NEW, index: true })
  status: TicketStatus;

  @Prop({ type: String, default: '' })
  adminNote: string;

  @Prop({ type: [TicketReplySchema], default: [] })
  replies: TicketReply[];

  createdAt: Date;
  updatedAt: Date;
}

export type SupportTicketDocument = SupportTicket & Document;
export const SupportTicketSchema = SchemaFactory.createForClass(SupportTicket);
SupportTicketSchema.index({ authorId: 1, createdAt: -1 });
SupportTicketSchema.index({ status: 1, createdAt: -1 });
