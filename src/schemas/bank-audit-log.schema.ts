import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type BankAuditLogDocument = BankAuditLog & Document;

export type BankAuditAction =
  | 'create'
  | 'update'
  | 'soft_delete'
  | 'restore'
  | 'hard_delete'
  | 'bulk_update'
  | 'import'
  | 'merge'
  | 'sync_snapshots'
  | 'rollback';

/**
 * Журнал изменений банка заданий: обеспечивает прозрачность администрирования,
 * просмотр diff (before/after) и откат правок, удалений и слияний.
 */
@Schema({ collection: 'bank_audit_logs', versionKey: false, timestamps: false })
export class BankAuditLog {
  @Prop({ type: String, required: true, index: true })
  action: BankAuditAction;

  @Prop({ type: String, required: true })
  actorId: string;

  @Prop({ type: String, required: true })
  actorEmail: string;

  @Prop({ type: String, default: null, index: true })
  taskId?: string | null;

  @Prop({ type: String, default: null, index: true })
  taskGuid?: string | null;

  @Prop({ type: Number, default: 1 })
  affectedCount: number;

  @Prop({ type: String, required: true })
  summary: string;

  @Prop({ type: Object, default: null })
  before?: Record<string, any> | null;

  @Prop({ type: Object, default: null })
  after?: Record<string, any> | null;

  @Prop({ type: Object, default: null })
  meta?: Record<string, any> | null;

  @Prop({ type: Date, default: () => new Date(), index: true })
  createdAt: Date;
}

export const BankAuditLogSchema = SchemaFactory.createForClass(BankAuditLog);
BankAuditLogSchema.index({ createdAt: -1 });
BankAuditLogSchema.index({ taskId: 1, createdAt: -1 });
