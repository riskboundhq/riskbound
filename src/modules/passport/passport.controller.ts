import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import {
  admissionSchema,
  admitOrgSchema,
  checkSchema,
  issueSchema,
  PASSPORTS,
  removeOrgSchema,
  type AdmitOrg,
  type CheckPassport,
  type IssuePassport,
  type PassportService,
  type RemoveOrg,
  type SetAdmission,
} from './passport.service';

const previewSchema = z.object({ agent: z.string().min(1).max(120) });

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

// A passport for an agent, and admitting an outside agent on one
// (docs/adr/0041).
@Controller('v1/passports')
@UseGuards(ApiKeyGuard)
export class PassportController {
  constructor(@Inject(PASSPORTS) private readonly passports: PassportService) {}

  // Makes a passport for an agent, to show at one place. An agent's own key
  // asks for its own; a key bound to other agents is refused.
  @Post()
  @HttpCode(200)
  issue(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(issueSchema)) body: IssuePassport,
  ) {
    return this.passports.issue(principal, body);
  }

  // The id other organisations list to admit this one's agents.
  @Get('org')
  @Roles('admin')
  async org(@CurrentPrincipal() principal: Principal) {
    return {
      available: this.passports.available,
      org: await this.passports.org(principal.tenantId),
    };
  }

  // What a passport for an agent would say now. Signs nothing.
  @Get('preview')
  @Roles('admin')
  preview(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(previewSchema)) query: z.infer<typeof previewSchema>,
  ) {
    return this.passports.preview(principal.tenantId, query.agent);
  }

  // Checks a passport shown to this organisation. For its gateway, before
  // it opens a session, and for an admin.
  @Post('check')
  @HttpCode(200)
  @Roles('admin', 'gateway')
  async check(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(checkSchema)) body: CheckPassport,
  ) {
    const checked = await this.passports.check(principal.tenantId, body);
    return checked.admitted
      ? { admitted: true, reason: null, passport: checked.passport }
      : {
          admitted: false,
          reason: checked.reason,
          passport: checked.passport,
          ...(checked.unmet ? { unmet: checked.unmet } : {}),
        };
  }

  @Get('admission')
  @Roles('admin')
  admission(@CurrentPrincipal() principal: Principal) {
    return this.passports.admission(principal.tenantId);
  }

  @Put('admission')
  @Roles('admin')
  setAdmission(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(admissionSchema)) body: SetAdmission,
  ) {
    return this.passports.setAdmission(
      principal.tenantId,
      body.mode,
      actor(principal, body.actor),
    );
  }

  @Post('admission/orgs')
  @HttpCode(200)
  @Roles('admin')
  admitOrg(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(admitOrgSchema)) body: AdmitOrg,
  ) {
    return this.passports.admitOrg(
      principal.tenantId,
      body,
      actor(principal, body.actor),
    );
  }

  @Post('admission/orgs/remove')
  @HttpCode(200)
  @Roles('admin')
  removeOrg(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(removeOrgSchema)) body: RemoveOrg,
  ) {
    return this.passports.removeOrg(
      principal.tenantId,
      body.org_id,
      actor(principal, body.actor),
    );
  }
}
