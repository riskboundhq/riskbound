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
  approveToolsSchema,
  TOOLS,
  toolsRuleSchema,
  toolsSeenSchema,
  type ApproveTools,
  type ToolsSeen,
  type ToolsService,
} from './tools.service';

const listSchema = z.object({ agent: z.string().min(1).max(120).optional() });

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

// The tools each agent is offered, and which a person approved
// (docs/adr/0038).
@Controller('v1/tools')
@UseGuards(ApiKeyGuard)
export class ToolsController {
  constructor(@Inject(TOOLS) private readonly tools: ToolsService) {}

  // What the gateway reports when it lists an agent's tools.
  @Post('seen')
  @HttpCode(200)
  seen(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(toolsSeenSchema)) body: ToolsSeen,
  ) {
    return this.tools.seen(principal.tenantId, body, principal);
  }

  @Get()
  @Roles('admin')
  async list(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(listSchema)) query: z.infer<typeof listSchema>,
  ) {
    return { tools: await this.tools.list(principal.tenantId, query.agent) };
  }

  // Approves tools as they were last seen.
  @Post('approve')
  @HttpCode(200)
  @Roles('admin')
  approve(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(approveToolsSchema)) body: ApproveTools,
  ) {
    return this.tools.approve(principal.tenantId, {
      ...body,
      actor: actor(principal, body.actor),
    });
  }

  @Get('rule')
  @Roles('admin')
  rule(@CurrentPrincipal() principal: Principal) {
    return this.tools.rule(principal.tenantId);
  }

  // On, the gateway stops offering every tool that is not approved.
  @Put('rule')
  @Roles('admin')
  setRule(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(toolsRuleSchema)) body: z.infer<typeof toolsRuleSchema>,
  ) {
    return this.tools.setRule(
      principal.tenantId,
      body.approved_only,
      actor(principal, body.actor),
    );
  }
}
