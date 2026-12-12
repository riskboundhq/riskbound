import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import {
  CERTIFICATION,
  issueSchema,
  listSchema,
  type CertificationService,
  type IssueCertificate,
  type ListCertificate,
} from './certification.service';

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

// Riskbound Certified, for an organisation's admins (docs/adr/0049).
@Controller('v1/certification')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class CertificationController {
  constructor(
    @Inject(CERTIFICATION) private readonly certification: CertificationService,
  ) {}

  // Where the organisation stands against the standard now.
  @Get()
  status(@CurrentPrincipal() principal: Principal) {
    return this.certification.status(principal.tenantId);
  }

  @Post('issue')
  @HttpCode(201)
  issue(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(issueSchema)) body: IssueCertificate,
  ) {
    return this.certification.issue(principal, body, actor(principal, body.actor));
  }

  @Post('list')
  @HttpCode(200)
  list(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(listSchema)) body: ListCertificate,
  ) {
    return this.certification.setListed(
      principal.tenantId,
      { on: body.on },
      actor(principal, body.actor),
    );
  }

  @Post('withdraw')
  @HttpCode(204)
  async withdraw(@CurrentPrincipal() principal: Principal) {
    await this.certification.withdraw(principal.tenantId, actor(principal, undefined));
  }
}

// For anyone, with no key: the standard, the directory and one certificate.
// The ids are long and random, and no answer names a tenant.
@Controller('v1/certified')
export class CertifiedController {
  constructor(
    @Inject(CERTIFICATION) private readonly certification: CertificationService,
  ) {}

  @Get()
  async list() {
    return { certificates: await this.certification.listed() };
  }

  @Get('standard')
  standard() {
    return this.certification.standard();
  }

  @Get(':id')
  one(@Param('id') id: string) {
    return this.certification.published(id);
  }
}
