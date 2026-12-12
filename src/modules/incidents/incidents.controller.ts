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
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import {
  addItemSchema,
  INCIDENTS,
  listIncidentsSchema,
  openIncidentSchema,
  type AddItem,
  type IncidentsService,
  type ListIncidents,
  type OpenIncident,
} from './incidents.service';

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

const actorSchema = z.object({ actor: z.string().trim().min(1).max(120).optional() });

// Incidents (docs/adr/0050), for an organisation's admins.
@Controller('v1/incidents')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class IncidentsController {
  constructor(@Inject(INCIDENTS) private readonly incidents: IncidentsService) {}

  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(listIncidentsSchema)) query: ListIncidents,
  ) {
    return this.incidents.list(principal.tenantId, query);
  }

  @Post()
  @HttpCode(201)
  open(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(openIncidentSchema)) body: OpenIncident,
  ) {
    return this.incidents.open(principal.tenantId, body, actor(principal, body.actor));
  }

  @Get(':id')
  get(@CurrentPrincipal() principal: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.incidents.get(principal.tenantId, id);
  }

  // One signed file about the incident, to hand to someone outside.
  @Get(':id/pack')
  pack(@CurrentPrincipal() principal: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.incidents.pack(principal.tenantId, id);
  }

  @Post(':id/items')
  @HttpCode(200)
  add(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(addItemSchema)) body: AddItem,
  ) {
    return this.incidents.add(principal.tenantId, id, body, actor(principal, body.actor));
  }

  @Post(':id/close')
  @HttpCode(200)
  close(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(actorSchema)) body: z.infer<typeof actorSchema>,
  ) {
    return this.incidents.setStatus(
      principal.tenantId,
      id,
      'closed',
      actor(principal, body.actor),
    );
  }

  @Post(':id/reopen')
  @HttpCode(200)
  reopen(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(actorSchema)) body: z.infer<typeof actorSchema>,
  ) {
    return this.incidents.setStatus(
      principal.tenantId,
      id,
      'open',
      actor(principal, body.actor),
    );
  }
}
