import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Board, BoardSchema } from '../../schemas/board.schema';
import { TestAttempt, TestAttemptSchema } from '../../schemas/test-attempt.schema';
import { User, UserSchema } from '../../schemas/user.schema';
import { IntegrationModule } from '../integration/integration.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BoardsController } from './boards.controller';
import { BoardsService } from './boards.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Board.name, schema: BoardSchema },
      { name: User.name, schema: UserSchema },
      { name: TestAttempt.name, schema: TestAttemptSchema },
    ]),
    IntegrationModule,
    NotificationsModule,
  ],
  controllers: [BoardsController],
  providers: [BoardsService],
})
export class BoardsModule {}
