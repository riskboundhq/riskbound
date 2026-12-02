import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import { SLACK, SlackService } from './slack.service';

const slackId = z.string().regex(/^[A-Z0-9]{2,40}$/, 'A Slack id, such as U0123ABCD');

const settingsSchema = z.object({
  team_id: slackId,
  channel_id: slackId,
  actor: z.string().min(1).max(200),
});

const approverSchema = z.object({
  slack_user_id: slackId,
  approver: z.string().min(1).max(200),
  actor: z.string().min(1).max(200),
});

const removeSchema = z.object({ actor: z.string().min(1).max(200) });

// Admin routes: where approval requests go in Slack, and who may answer
// them there. Every change is recorded as an event.
@Controller('v1/slack')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class SlackController {
  constructor(@Inject(SLACK) private readonly slack: SlackService) {}

  @Get()
  status(@CurrentPrincipal() principal: Principal) {
    return this.slack.status(principal.tenantId);
  }

  @Post('settings')
  @HttpCode(200)
  settings(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(settingsSchema)) body: z.infer<typeof settingsSchema>,
  ) {
    return this.slack.setSettings(
      principal.tenantId,
      { teamId: body.team_id, channelId: body.channel_id },
      actorOf(principal, body.actor),
    );
  }

  @Post('approvers')
  @HttpCode(200)
  setApprover(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(approverSchema)) body: z.infer<typeof approverSchema>,
  ) {
    return this.slack.setApprover(
      principal.tenantId,
      { slackUserId: body.slack_user_id, approver: body.approver },
      actorOf(principal, body.actor),
    );
  }

  @Post('approvers/:slackUserId/remove')
  @HttpCode(200)
  removeApprover(
    @CurrentPrincipal() principal: Principal,
    @Param('slackUserId') slackUserId: string,
    @Body(new ZodPipe(removeSchema)) body: z.infer<typeof removeSchema>,
  ) {
    return this.slack.removeApprover(
      principal.tenantId,
      slackUserId,
      actorOf(principal, body.actor),
    );
  }
}

// Slack calls this when someone presses Approve or Deny. There is no API
// key: the request is trusted only if its Slack signature checks out, which
// needs the raw body (the app is created with rawBody on, see main.ts).
@Controller('v1/slack')
export class SlackInteractionsController {
  constructor(@Inject(SLACK) private readonly slack: SlackService) {}

  @Post('interactions')
  @HttpCode(200)
  async interactions(
    @Req() req: { rawBody?: Buffer },
    @Headers('x-slack-request-timestamp') timestamp: string | undefined,
    @Headers('x-slack-signature') signature: string | undefined,
  ): Promise<string> {
    await this.slack.handleInteraction({
      rawBody: req.rawBody?.toString('utf8'),
      timestamp,
      signature,
    });
    // Slack needs only a 200. What happened is posted back to the message.
    return '';
  }
}
