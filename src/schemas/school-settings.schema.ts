import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

/** Общие настройки школы из мини-приложения; платформе нужны только ставки по умолчанию. */
@Schema({ collection: 'schoolsettings', timestamps: false })
export class SchoolSettings {
  @Prop({ type: String })
  key: string;

  @Prop({ type: Object })
  rates?: Record<string, number>;

  @Prop({ type: Object })
  tariffs?: Record<string, any>;
}
export type SchoolSettingsDocument = SchoolSettings & Document;
export const SchoolSettingsSchema = SchemaFactory.createForClass(SchoolSettings);
