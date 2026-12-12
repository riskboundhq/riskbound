import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import { BILLING, type BillingService } from './billing.service';

const actorSchema = z.object({ actor: z.string().trim().min(1).max(120).optional() });

// Billing (docs/adr/0051), for an organisation's admins.
@Controller('v1/billing')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class BillingController {
  constructor(@Inject(BILLING) private readonly billing: BillingService) {}

  @Get()
  status(@CurrentPrincipal() principal: Principal) {
    return this.billing.status(principal.tenantId);
  }

  // A link to Stripe's page where a way to pay is added.
  @Post('checkout')
  @HttpCode(200)
  checkout(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(actorSchema)) body: z.infer<typeof actorSchema>,
  ) {
    return this.billing.checkout(
      principal.tenantId,
      actorOf(principal, body.actor ?? `admin key ${principal.keyId}`),
    );
  }

  // A link to Stripe's page for the card, the invoices and cancelling.
  @Post('portal')
  @HttpCode(200)
  portal(@CurrentPrincipal() principal: Principal) {
    return this.billing.portal(principal.tenantId);
  }
}

// Stripe calls this when a subscription changes. There is no API key: the
// request is trusted only if its Stripe signature checks, which needs the
// raw body (the app is created with rawBody on, see main.ts).
@Controller('v1/billing')
export class BillingWebhookController {
  constructor(@Inject(BILLING) private readonly billing: BillingService) {}

  @Post('stripe')
  @HttpCode(200)
  async stripe(
    @Req() req: { rawBody?: Buffer },
    @Headers('stripe-signature') signature: string | undefined,
  ): Promise<{ received: true }> {
    const ok = await this.billing.webhook({
      rawBody: req.rawBody?.toString('utf8'),
      signature,
    });
    // The same answer for "billing is off" and "the signature is wrong".
    if (!ok) throw new NotFoundException();
    return { received: true };
  }
}
