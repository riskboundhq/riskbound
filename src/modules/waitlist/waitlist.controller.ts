import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ZodPipe } from '../../common/zod.pipe';
import {
  joinWaitlistSchema,
  WAITLIST,
  type JoinWaitlist,
  type WaitlistService,
} from './waitlist.service';

// No key: this is the sign-up form on the website. It answers the same way
// whether or not the address was already on the list.
@Controller('v1/waitlist')
export class WaitlistController {
  constructor(@Inject(WAITLIST) private readonly waitlist: WaitlistService) {}

  @Post()
  @HttpCode(202)
  async join(@Body(new ZodPipe(joinWaitlistSchema)) body: JoinWaitlist) {
    await this.waitlist.join(body);
    return { ok: true };
  }
}
