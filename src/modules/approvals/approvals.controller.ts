import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, People, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import { personRequired, SIGN_IN_RULE, type SignInRule } from '../auth/dashboard-sso';
import { boundedArray } from '../../common/bounded-array';
import {
  APPROVAL_EMAIL,
  MAX_APPROVAL_ADDRESSES,
  type ApprovalEmail,
  type ApprovalEmailSettings,
} from './approval-email';
import { APPROVALS, ApprovalsService } from './approvals.service';

const resolveSchema = z.object({
  approve: z.boolean(),
  resolved_by: z.string().min(1).max(200),
  note: z.string().max(2000).optional(),
});

const emailSchema = z
  .object({
    enabled: z.boolean(),
    addresses: boundedArray(z.string().trim().email().max(254), {
      max: MAX_APPROVAL_ADDRESSES,
    }),
    actor: z.string().min(1).max(200),
  })
  .strict();

const emailWire = (e: ApprovalEmail) => ({
  available: e.available,
  enabled: e.enabled,
  addresses: e.addresses,
  default_address: e.defaultAddress,
});

// Admin keys only. An agent key can never approve, so an agent cannot
// approve its own request.
@Controller('v1/approvals')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class ApprovalsController {
  constructor(
    @Inject(APPROVALS) private readonly approvals: ApprovalsService,
    @Inject(SIGN_IN_RULE) private readonly signIn: SignInRule,
    @Inject(APPROVAL_EMAIL) private readonly emailSettings: ApprovalEmailSettings,
  ) {}

  // Who is emailed when an action waits for a person (docs/adr/0035).
  // Anyone who may read the dashboard may see it; only an admin changes it.
  @Get('email')
  async email(@CurrentPrincipal() principal: Principal) {
    return emailWire(await this.emailSettings.get(principal.tenantId));
  }

  @Put('email')
  async setEmail(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(emailSchema)) body: z.infer<typeof emailSchema>,
  ) {
    return emailWire(
      await this.emailSettings.set(
        principal.tenantId,
        { enabled: body.enabled, addresses: body.addresses },
        actorOf(principal, body.actor),
      ),
    );
  }

  @Get()
  listPending(@CurrentPrincipal() principal: Principal) {
    return this.approvals.listPending(principal.tenantId);
  }

  // Answering a request is what an approver is for.
  @People('approver')
  @Post(':id/resolve')
  @HttpCode(200)
  async resolve(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(resolveSchema)) body: z.infer<typeof resolveSchema>,
  ) {
    // Where people must sign in as themselves, an approval must name a
    // person who did, so an admin key cannot answer one. Slack approvers
    // are named people too and keep working (ADR 0011).
    if (!principal.person) {
      const rule = await this.signIn.required(principal.tenantId);
      if (rule) {
        throw personRequired(rule, {
          sso: 'This organisation requires SSO. Approvals are answered by a person signed in with SSO, or in Slack',
          people:
            'This organisation signs people in with a passkey. Approvals are answered by a signed-in person, or in Slack',
        });
      }
    }
    return this.approvals.resolve(principal.tenantId, id, {
      approve: body.approve,
      // A signed-in person is recorded as themselves, whatever the body says.
      resolvedBy: actorOf(principal, body.resolved_by),
      note: body.note,
      person: principal.person,
    });
  }
}
