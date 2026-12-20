import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { Subject } from './subject.enum';
import type { PaySource, TariffId } from '../common/payments.constants';

export type PaymentDocument = Payment & Document;

export type PaymentStatus =
  | 'NEW'
  | 'FORM_SHOWED'
  | 'AUTHORIZED'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'CANCELED'
  | 'FAILED';

@Schema({ timestamps: true, collection: 'payments' })
export class Payment {
  @Prop({ type: String, required: true, unique: true, index: true })
  orderId: string;

  @Prop({ type: String, default: null, index: true })
  paymentId: string | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true })
  tariffId: TariffId;

  @Prop({ type: String, required: true })
  tariffName: string;

  @Prop({ type: [String], enum: Subject, default: [] })
  subjects: Subject[];

  @Prop({ type: Number, default: 1 })
  lessonsPerWeek: number;

  @Prop({ type: Number, default: 60 })
  durationMinutes: number;

  @Prop({ type: Number, default: 2 })
  callsPerMonth: number;

  @Prop({ type: String, enum: ['month', 'year'], default: 'month' })
  period: 'month' | 'year';

  @Prop({ type: Number, default: 30 })
  periodDays: number;

  @Prop({ type: Number, required: true })
  amountRub: number;

  @Prop({ type: Number, required: true })
  baseAmountRub: number;

  @Prop({ type: Number, default: 0 })
  discountPercent: number;

  @Prop({ type: String, default: 'NEW' })
  status: PaymentStatus;

  @Prop({ type: String, default: null })
  paymentUrl: string | null;

  @Prop({ type: String, default: '' })
  customerEmail: string;

  @Prop({ type: String, default: '' })
  customerPhone: string;

  @Prop({ type: String, default: '' })
  customerName: string;

  @Prop({ type: String, default: 'other' })
  source: PaySource;

  @Prop({ type: Boolean, default: true })
  isDemoTerminal: boolean;

  @Prop({ type: String, default: null })
  pan: string | null;

  @Prop({ type: Boolean, default: false })
  fulfilled: boolean;

  @Prop({ type: Date, default: null })
  paidAt: Date | null;

  @Prop({ type: Date, default: null })
  expiresAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export const PaymentSchema = SchemaFactory.createForClass(Payment);
PaymentSchema.index({ userId: 1, createdAt: -1 });
