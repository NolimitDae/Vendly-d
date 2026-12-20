// external imports
import { MiddlewareConsumer, Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { RedisModule } from '@nestjs-modules/ioredis';
import { ScheduleModule } from '@nestjs/schedule';
import { ContractsModule } from './modules/contracts/contracts.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { PlatformModule } from './modules/platform/platform.module';
import { RentalsModule } from './modules/rentals/rentals.module';
import { EventToolsModule } from './modules/events/tools/event-tools.module';
import { GeoModule } from './modules/geo/geo.module';
import { OnboardingModule } from './modules/onboarding/onboarding.module';
import { CalendarSyncModule } from './modules/calendar-sync/calendar-sync.module';
import { AddOnsModule } from './modules/add-ons/add-ons.module';
import { PlanningModule } from './modules/planning/planning.module';
import { LicenceFilesModule } from './modules/licence-files/licence-files.module';

// internal imports
import appConfig from './config/app.config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { EmailCaseMiddleware } from './common/middleware/email-case.middleware';
import { LoggerMiddleware } from './common/middleware/logger.middleware';
import { AuthModule } from './modules/auth/auth.module';
import { PrismaModule } from './prisma/prisma.module';
import { ThrottlerBehindProxyGuard } from './common/guard/throttler-behind-proxy.guard';
import { AbilityModule } from './ability/ability.module';
import { MailModule } from './mail/mail.module';
import { ApplicationModule } from './modules/application/application.module';
import { AdminModule } from './modules/admin/admin.module';
import { ChatModule } from './modules/chat/chat.module';
import { PaymentModule } from './modules/payment/payment.module';
import { PrometheusModule } from './prometheus/prometheus.module';
import { RepositoryModule } from './common/repository/repository.module';
import { VendorModule } from './modules/vendor/vendor.module';
import { MarketplaceModule } from './modules/marketplace/marketplace.module';
import { BookingModule } from './modules/booking/booking.module';
import { ReviewModule } from './modules/review/review.module';
import { EventPlannerModule } from './modules/event-planner/event-planner.module';
import { SavedListingsModule } from './modules/saved-listings/saved-listings.module';
import { SavedVendorsModule } from './modules/saved-vendors/saved-vendors.module';
import { EventRequestsModule } from './modules/event-requests/event-requests.module';
import { EventsModule } from './modules/events/events.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';


@Module({
  imports: [
    ScheduleModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig],
    }),
    BullModule.forRoot({
      connection: {
        ...appConfig().redis,
        connectTimeout: 5000,
        maxRetriesPerRequest: null,
        retryStrategy: (times: number) => (times > 2 ? null : times * 500),
      },
    }),
    RedisModule.forRoot({
      type: 'single',
      options: {
        ...appConfig().redis,
        connectTimeout: 5000,
        maxRetriesPerRequest: 3,
        retryStrategy: (times: number) => (times > 2 ? null : times * 500),
      },
    }),
    ThrottlerModule.forRoot([
      {
        name: 'short',
        ttl: 1000,
        limit: 10,
      },
      {
        name: 'medium',
        ttl: 10000,
        limit: 50,
      },
      {
        name: 'long',
        ttl: 60000,
        limit: 200,
      },
    ]),
    // General modules
    PrismaModule,
    RepositoryModule,
    AuthModule,
    AbilityModule,
    MailModule,
    ApplicationModule,
    AdminModule,
    ChatModule,
    PaymentModule,
    PrometheusModule,
    VendorModule,
    MarketplaceModule,
    BookingModule,
    ReviewModule,
    EventPlannerModule,
    SavedListingsModule,
    SavedVendorsModule,
    EventRequestsModule,
    EventsModule,
    SubscriptionsModule,
    ContractsModule,
    PaymentsModule,
    PlatformModule,
    RentalsModule,
    EventToolsModule,
    GeoModule,
    OnboardingModule,
    CalendarSyncModule,
    AddOnsModule,
    PlanningModule,
    LicenceFilesModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_GUARD,
      // per visitor: every request reaches the API through Railway's edge (and website calls through the website)
      useClass: ThrottlerBehindProxyGuard,
    },
    AppService,
  ],
})
export class AppModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LoggerMiddleware, EmailCaseMiddleware).forRoutes('{*splat}');
  }
}
