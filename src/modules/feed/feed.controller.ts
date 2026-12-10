import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import type { Principal } from '../auth/api-keys.service';
import { FEED, feedSchema, type FeedQuery, type FeedService } from './feed.service';

// A feed for security tools (docs/adr/0042). The one route a feed key can
// call. An admin key can read it too.
@Controller('v1/feed')
@UseGuards(ApiKeyGuard)
@Roles('admin', 'feed')
export class FeedController {
  constructor(@Inject(FEED) private readonly feed: FeedService) {}

  @Get()
  read(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(feedSchema)) query: FeedQuery,
  ) {
    return this.feed.read(principal.tenantId, principal.keyId, query);
  }
}
