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
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import { RUN_CONTROL, RunControlService } from './run';

const stopSchema = z.object({
  actor: z.string().min(1).max(200),
  reason: z.string().max(500).optional(),
});

// Run-level controls (docs/adr/0033). The trace of a run is under the same
// path, in src/modules/traces.
@Controller('v1/runs')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class RunControlController {
  constructor(@Inject(RUN_CONTROL) private readonly runs: RunControlService) {}

  // Stops one run. Every later action that names it is blocked with
  // run_stopped. The agent's other runs go on.
  @Post(':id/stop')
  @HttpCode(200)
  stop(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(stopSchema)) body: z.infer<typeof stopSchema>,
  ) {
    return this.runs.stop(
      principal.tenantId,
      id,
      actorOf(principal, body.actor),
      body.reason,
    );
  }

  // What the run has used so far, by agent, and whether it was stopped.
  @Get(':id/control')
  control(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.runs.view(principal.tenantId, id);
  }
}
