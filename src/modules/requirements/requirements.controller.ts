import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import {
  checkOwnSchema,
  publishRequirementsSchema,
  REQUIREMENTS,
  setRequirementsSchema,
  type PublishRequirements,
  type RequirementsService,
  type SetRequirements,
} from './requirements.service';

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

const actorSchema = z.object({ actor: z.string().trim().min(1).max(120).optional() });

// What an organisation requires of an outside agent (docs/adr/0045).
@Controller('v1/requirements')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class RequirementsController {
  constructor(@Inject(REQUIREMENTS) private readonly requirements: RequirementsService) {}

  @Get()
  get(@CurrentPrincipal() principal: Principal) {
    return this.requirements.get(principal.tenantId);
  }

  @Put()
  set(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(setRequirementsSchema)) body: SetRequirements,
  ) {
    return this.requirements.set(principal.tenantId, body, actor(principal, body.actor));
  }

  @Post('publish')
  @HttpCode(200)
  publish(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(publishRequirementsSchema)) body: PublishRequirements,
  ) {
    return this.requirements.publish(
      principal.tenantId,
      body,
      actor(principal, body.actor),
    );
  }

  @Post('unpublish')
  @HttpCode(200)
  unpublish(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(actorSchema)) body: z.infer<typeof actorSchema>,
  ) {
    return this.requirements.unpublish(principal.tenantId, actor(principal, body.actor));
  }

  // One of the caller's own agents against another organisation's published
  // rules. Reads only.
  @Post('check/:id')
  @HttpCode(200)
  check(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body(new ZodPipe(checkOwnSchema)) body: z.infer<typeof checkOwnSchema>,
  ) {
    return this.requirements.checkOwn(principal.tenantId, id, body.agent);
  }
}

// Published rules. No key: the link is what lets someone read them, and
// they show only what the organisation chose to show.
@Controller('v1/required')
export class RequiredController {
  constructor(@Inject(REQUIREMENTS) private readonly requirements: RequirementsService) {}

  @Get(':id')
  get(@Param('id') id: string) {
    return this.requirements.published(id);
  }
}
