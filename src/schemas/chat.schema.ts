import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

/**
 * Диалог «преподаватель — ученик». Ровно один на пару (уникальный индекс).
 *
 * Счётчики непрочитанного хранятся на самом диалоге и меняются атомарно:
 * список диалогов с бейджами открывается чаще, чем пишутся сообщения, и
 * считать непрочитанные подсчётом сообщений на каждый показ дороже.
 */
@Schema({ collection: 'chatthreads', timestamps: true })
export class ChatThread {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  teacherId: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  studentId: Types.ObjectId;

  @Prop({ type: Date, default: null })
  lastMessageAt: Date | null;

  /** Превью для списка; полный текст — в сообщениях. */
  @Prop({ type: String, default: '' })
  lastText: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  lastSenderId: Types.ObjectId | null;

  @Prop({ type: Number, default: 0 })
  teacherUnread: number;

  @Prop({ type: Number, default: 0 })
  studentUnread: number;

  /** Когда каждая сторона в последний раз открывала диалог — для «прочитано». */
  @Prop({ type: Date, default: null })
  teacherReadAt: Date | null;

  @Prop({ type: Date, default: null })
  studentReadAt: Date | null;
}
export type ChatThreadDocument = ChatThread & Document;
export const ChatThreadSchema = SchemaFactory.createForClass(ChatThread);
ChatThreadSchema.index({ teacherId: 1, studentId: 1 }, { unique: true });
ChatThreadSchema.index({ teacherId: 1, lastMessageAt: -1 });
ChatThreadSchema.index({ studentId: 1, lastMessageAt: -1 });

@Schema({ _id: false })
export class ChatAttachment {
  @Prop({ type: String, required: true })
  url: string;

  @Prop({ type: String, default: '' })
  fileName: string;

  @Prop({ type: Number, default: 0 })
  fileSize: number;

  @Prop({ type: String, default: '' })
  mimeType: string;
}
export const ChatAttachmentSchema = SchemaFactory.createForClass(ChatAttachment);

@Schema({ collection: 'chatmessages', timestamps: { createdAt: true, updatedAt: false } })
export class ChatMessage {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'ChatThread', required: true })
  threadId: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  senderId: Types.ObjectId;

  @Prop({ type: String, default: '', maxlength: 4000 })
  text: string;

  @Prop({ type: [ChatAttachmentSchema], default: [] })
  attachments: ChatAttachment[];

  createdAt: Date;
}
export type ChatMessageDocument = ChatMessage & Document;
export const ChatMessageSchema = SchemaFactory.createForClass(ChatMessage);
ChatMessageSchema.index({ threadId: 1, createdAt: -1 });
