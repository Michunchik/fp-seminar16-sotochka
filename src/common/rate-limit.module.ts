import { Global, Module } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MongoThrottlerStorage } from './mongo-throttler.storage';
import { RateLimit, RateLimitDocument, RateLimitSchema } from '../schemas/rate-limit.schema';

/**
 * Общий счётчик обращений. Им пользуется и ThrottlerGuard, и вход — там
 * счёт идёт по неудачным попыткам, а не по всем запросам, поэтому хранилище
 * нужно одно, а не два.
 */
@Global()
@Module({
  imports: [MongooseModule.forFeature([{ name: RateLimit.name, schema: RateLimitSchema }])],
  providers: [
    {
      provide: MongoThrottlerStorage,
      inject: [getModelToken(RateLimit.name)],
      useFactory: (model: Model<RateLimitDocument>) => new MongoThrottlerStorage(model),
    },
  ],
  exports: [MongoThrottlerStorage],
})
export class RateLimitModule {}
