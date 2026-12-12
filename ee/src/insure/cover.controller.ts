import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../../src/common/zod.pipe';
import {
  ApiKeyGuard,
  CurrentPrincipal,
  Roles,
} from '../../../src/modules/auth/api-key.guard';
import { actorOrKey, type Principal } from '../../../src/modules/auth/api-keys.service';
import {
  CLAIMS,
  decideClaimSchema,
  listClaimsSchema,
  openClaimSchema,
  paidClaimSchema,
  type ClaimsService,
  type DecideClaim,
  type ListClaims,
  type OpenClaim,
  type PaidClaim,
} from './claims.service';
import {
  activateCoverSchema,
  actorSchema,
  COVER,
  createCoverSchema,
  type ActivateCover,
  type CoverService,
  type CreateCover,
} from './cover.service';

const downloadSchema = z.object({ download: z.enum(['0', '1']).default('0') });
type Download = z.infer<typeof downloadSchema>;
type Actor = z.infer<typeof actorSchema>;

interface Reply {
  setHeader(name: string, value: string): void;
  send(body: string): void;
}

function sendJson(reply: Reply, body: unknown, download: boolean, name: string) {
  reply.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (download) {
    reply.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  }
  reply.send(JSON.stringify(body, null, 2));
}

// Cover: the terms of a guarantee, and what was guaranteed under them
// (docs/adr/0044). Admin only, like the rest of Insure.
@Controller('v1/insure/covers')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class CoverController {
  constructor(@Inject(COVER) private readonly covers: CoverService) {}

  @Post()
  create(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(createCoverSchema)) body: CreateCover,
  ) {
    return this.covers.create(
      principal.tenantId,
      body,
      actorOrKey(principal, body.actor),
    );
  }

  @Get()
  list(@CurrentPrincipal() principal: Principal) {
    return this.covers.list(principal.tenantId);
  }

  @Get(':id')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.covers.get(principal.tenantId, id);
  }

  // A person says the provider agreed, and the cover is in force from now.
  @Post(':id/activate')
  @HttpCode(200)
  activate(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(activateCoverSchema)) body: ActivateCover,
  ) {
    return this.covers.activate(
      principal.tenantId,
      id,
      body,
      actorOrKey(principal, body.actor),
    );
  }

  @Post(':id/end')
  @HttpCode(200)
  end(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(actorSchema)) body: Actor,
  ) {
    return this.covers.end(principal.tenantId, id, actorOrKey(principal, body.actor));
  }

  // The value guaranteed month by month and the fee on it, signed.
  // `download=1` sends it as a file.
  @Get(':id/statement')
  async statement(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(downloadSchema)) query: Download,
    @Res() reply: Reply,
  ) {
    const signed = await this.covers.statement(principal.tenantId, id);
    sendJson(
      reply,
      signed,
      query.download === '1',
      `riskbound-cover-statement-${id}.json`,
    );
  }
}

// Claims on a cover (docs/adr/0044).
@Controller('v1/insure/claims')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class ClaimsController {
  constructor(@Inject(CLAIMS) private readonly claims: ClaimsService) {}

  @Post()
  open(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(openClaimSchema)) body: OpenClaim,
  ) {
    return this.claims.open(principal.tenantId, body, actorOrKey(principal, body.actor));
  }

  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(listClaimsSchema)) query: ListClaims,
  ) {
    return this.claims.list(principal.tenantId, query);
  }

  @Get(':id')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.claims.get(principal.tenantId, id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  submit(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(actorSchema)) body: Actor,
  ) {
    return this.claims.submit(principal.tenantId, id, actorOrKey(principal, body.actor));
  }

  // What the provider answered.
  @Post(':id/decide')
  @HttpCode(200)
  decide(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(decideClaimSchema)) body: DecideClaim,
  ) {
    return this.claims.decide(
      principal.tenantId,
      id,
      body,
      actorOrKey(principal, body.actor),
    );
  }

  @Post(':id/paid')
  @HttpCode(200)
  paid(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(paidClaimSchema)) body: PaidClaim,
  ) {
    return this.claims.paid(
      principal.tenantId,
      id,
      body,
      actorOrKey(principal, body.actor),
    );
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  withdraw(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(actorSchema)) body: Actor,
  ) {
    return this.claims.withdraw(
      principal.tenantId,
      id,
      actorOrKey(principal, body.actor),
    );
  }

  // The signed claim file. `download=1` sends it as a file.
  @Get(':id/file')
  async file(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(downloadSchema)) query: Download,
    @Res() reply: Reply,
  ) {
    const signed = await this.claims.file(principal.tenantId, id);
    sendJson(reply, signed, query.download === '1', `riskbound-claim-file-${id}.json`);
  }
}
