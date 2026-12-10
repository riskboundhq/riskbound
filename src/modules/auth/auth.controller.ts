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
import { ApiKeyGuard, CurrentPrincipal, People, Roles } from './api-key.guard';
import { actorOf, type Principal } from './api-keys.service';
import { GATEWAY_KEYS, GatewayKeysService } from './gateway-keys.service';
import { KEYS, KeysService } from './keys.service';
import { boundedArray } from '../../common/bounded-array';

const agentKey = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Use lowercase letters, digits, - and _');

const createGatewayKeySchema = z.object({
  name: z.string().min(1).max(200),
  agents: boundedArray(agentKey, { min: 1, max: 200 }),
});

const revokeSchema = z.object({ actor: z.string().min(1).max(200) });

const createKeySchema = z.object({
  name: z.string().trim().min(1).max(200),
  // Agent keys call decisions. Admin keys run the tenant. Gateway keys are
  // made under /v1/gateway-keys, since they need their agents.
  // 'feed' reads the security feed and nothing else (docs/adr/0042).
  role: z.enum(['agent', 'admin', 'feed']).default('agent'),
  // For an agent key: the agents it may act for (docs/adr/0034). Left out,
  // the key may name any agent, unless the organisation refuses such keys.
  agents: boundedArray(agentKey, { max: 200 }).optional(),
  actor: z.string().min(1).max(200).optional(),
});

const bindingRuleSchema = z.object({
  bound_only: z.boolean(),
  actor: z.string().min(1).max(200).optional(),
});

const revokeKeySchema = z.object({ actor: z.string().min(1).max(200).optional() });

// Who a key change is recorded as when the caller names nobody: the key
// that made it.
const keyActor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

@Controller('v1/auth')
@UseGuards(ApiKeyGuard)
export class AuthController {
  // Confirms the calling key is live. Any valid key may call it. A revoked or
  // unknown key gets 401 from the guard. The gateway uses this to cut off a
  // revoked key, read-only tools included (docs/adr/0006), and to learn
  // which agents its own key is bound to (docs/adr/0012).
  @Get('key')
  key(@CurrentPrincipal() principal: Principal) {
    if (principal.role === 'gateway') {
      return {
        tenantId: principal.tenantId,
        role: principal.role,
        agents: principal.agents,
      };
    }
    // An agent key that is bound says which agents it may act for.
    if (principal.role === 'agent' && principal.bound) {
      return {
        tenantId: principal.tenantId,
        role: principal.role,
        agents: principal.agents,
      };
    }
    // For a person signed in with SSO, also what their role lets them do.
    return principal.person
      ? {
          tenantId: principal.tenantId,
          role: principal.role,
          person: { role: principal.person.role },
        }
      : { tenantId: principal.tenantId, role: principal.role };
  }
}

// Admin only. A gateway key is the one key that may mark a decision as made
// through the gateway (docs/adr/0012).
@Controller('v1/gateway-keys')
@UseGuards(ApiKeyGuard)
@Roles('admin')
// Keys are an admin's business, to read as well as to change.
@People('admin')
export class GatewayKeysController {
  constructor(
    @Inject(GATEWAY_KEYS) private readonly keys: GatewayKeysService,
    @Inject(KEYS) private readonly rules: KeysService,
  ) {}

  // The answer holds the full key. It is shown once and never again.
  @Post()
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(createGatewayKeySchema))
    body: z.infer<typeof createGatewayKeySchema>,
  ) {
    await this.rules.assertMayMakeKeys(principal);
    return this.keys.create(principal.tenantId, body);
  }

  @Get()
  list(@CurrentPrincipal() principal: Principal) {
    return this.keys.list(principal.tenantId);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  async revoke(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(revokeSchema)) body: z.infer<typeof revokeSchema>,
  ) {
    await this.keys.revoke(principal.tenantId, id, body.actor);
    return { revoked: true };
  }
}

// Admin only. Every key of the tenant: make agent and admin keys, list all
// of them with gateway keys and their agents, and revoke any (docs/adr/0017).
@Controller('v1/keys')
@UseGuards(ApiKeyGuard)
@Roles('admin')
@People('admin')
export class KeysController {
  constructor(@Inject(KEYS) private readonly keys: KeysService) {}

  // The answer holds the full key. It is shown once and never again.
  @Post()
  create(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(createKeySchema)) body: z.infer<typeof createKeySchema>,
  ) {
    return this.keys.create(
      principal,
      { name: body.name, role: body.role, agents: body.agents },
      keyActor(principal, body.actor),
    );
  }

  @Get()
  list(@CurrentPrincipal() principal: Principal) {
    return this.keys.list(principal.tenantId);
  }

  // Whether this organisation only accepts agent keys bound to an agent,
  // and how many live agent keys are not (docs/adr/0034).
  @Get('binding-rule')
  bindingRule(@CurrentPrincipal() principal: Principal) {
    return this.keys.bindingRule(principal.tenantId);
  }

  // Turning it on stops every unbound agent key at once.
  @Put('binding-rule')
  setBindingRule(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(bindingRuleSchema)) body: z.infer<typeof bindingRuleSchema>,
  ) {
    return this.keys.setBoundOnly(
      principal.tenantId,
      body.bound_only,
      keyActor(principal, body.actor),
    );
  }

  @Post(':id/revoke')
  @HttpCode(200)
  async revoke(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(revokeKeySchema)) body: z.infer<typeof revokeKeySchema>,
  ) {
    await this.keys.revoke(principal, id, keyActor(principal, body.actor));
    return { revoked: true };
  }
}
