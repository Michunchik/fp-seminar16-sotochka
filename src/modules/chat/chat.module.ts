import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ChatMessage, ChatMessageSchema, ChatThread, ChatThreadSchema } from '../../schemas/chat.schema';
import { User, UserSchema } from '../../schemas/user.schema';
import { IntegrationModule } from '../integration/integration.module';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ChatThread.name, schema: ChatThreadSchema },
      { name: ChatMessage.name, schema: ChatMessageSchema },
      { name: User.name, schema: UserSchema },
    ]),
    IntegrationModule,
  ],
  controllers: [ChatController],
  providers: [ChatService],
})
export class ChatModule {}
