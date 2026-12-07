import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, People, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import {
  DASHBOARD_SSO,
  SsoRequiredError,
  type DashboardSso,
} from '../auth/dashboard-sso';
import { APPROVALS, ApprovalsService } from './approvals.service';

const resolveSchema = z.object({
  approve: z.boolean(),
  resolved_by: z.string().min(1).max(200),
  note: z.string().max(2000).optional(),
});

// Admin keys only. An agent key can never approve, so an agent cannot
// approve its own request.
@Controller('v1/approvals')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class ApprovalsController {
  constructor(
    @Inject(APPROVALS) private readonly approvals: ApprovalsService,
    @Inject(DASHBOARD_SSO) private readonly sso: DashboardSso,
  ) {}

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
    // With SSO required, an approval must name a person the identity
    // provider vouched for, so an admin key cannot answer one. Slack
    // approvers are named people too and keep working (ADR 0011).
    if (!principal.person && (await this.sso.requiresSso(principal.tenantId))) {
      throw new SsoRequiredError(
        'This organisation requires SSO. Approvals are answered by a person signed in with SSO, or in Slack',
      );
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
