import { Controller, Get, Inject, Param, Query, Res, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import type { Principal } from '../auth/api-keys.service';
import { STANDARDS, StandardsService } from './standards.service';

const windowSchema = z.object({
  window_days: z.coerce.number().int().min(1).max(366).default(90),
});

interface Reply {
  setHeader(name: string, value: string): void;
  send(body: string): void;
}

// Phase 5: standards packs. Admin only, like the evidence routes. See
// docs/adr/0013.
@Controller('v1/standards')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class StandardsController {
  constructor(@Inject(STANDARDS) private readonly standards: StandardsService) {}

  // The frameworks mapped, with coverage counts. No tenant data.
  @Get()
  list() {
    return this.standards.list();
  }

  // Coverage for one framework, with what the tenant's records show.
  @Get(':framework')
  report(
    @CurrentPrincipal() principal: Principal,
    @Param('framework') framework: string,
    @Query(new ZodPipe(windowSchema)) query: z.infer<typeof windowSchema>,
  ) {
    return this.standards.report(principal.tenantId, framework, query.window_days);
  }

  // The same, signed, as a file. Check it with
  // scripts/verify-standards-pack.ts.
  @Get(':framework/export')
  async export(
    @CurrentPrincipal() principal: Principal,
    @Param('framework') framework: string,
    @Query(new ZodPipe(windowSchema)) query: z.infer<typeof windowSchema>,
    @Res() reply: Reply,
  ) {
    const signed = await this.standards.exportPack(
      principal.tenantId,
      framework,
      query.window_days,
    );
    const day = signed.pack.generatedAt.slice(0, 10);
    reply.setHeader('Content-Type', 'application/json; charset=utf-8');
    reply.setHeader(
      'Content-Disposition',
      `attachment; filename="riskbound-${signed.pack.framework.id}-pack-${day}.json"`,
    );
    reply.send(JSON.stringify(signed, null, 2) + '\n');
  }

  // The same pack as a document for a person: one HTML file to read, print
  // or save as a PDF. No scripts and nothing fetched, and the header says
  // so to the browser.
  @Get(':framework/report')
  async document(
    @CurrentPrincipal() principal: Principal,
    @Param('framework') framework: string,
    @Query(new ZodPipe(windowSchema)) query: z.infer<typeof windowSchema>,
    @Res() reply: Reply,
  ) {
    const doc = await this.standards.exportDocument(
      principal.tenantId,
      framework,
      query.window_days,
    );
    reply.setHeader('Content-Type', 'text/html; charset=utf-8');
    reply.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    );
    reply.setHeader('X-Content-Type-Options', 'nosniff');
    reply.setHeader('Cache-Control', 'no-store');
    reply.setHeader(
      'Content-Disposition',
      `attachment; filename="riskbound-${doc.frameworkId}-report-${doc.generatedAt.slice(0, 10)}.html"`,
    );
    reply.send(doc.html);
  }
}
