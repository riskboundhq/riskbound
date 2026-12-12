import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { ConflictError } from '../../common/errors';
import { decisions, toolExposures } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import {
  EXPOSURE_KINDS,
  exposureKindsOf,
  exposureOf,
  type ExposureKind,
} from './exposure';

export const TOOL_EXPOSURE = Symbol('TOOL_EXPOSURE');

// The most tools one organisation can have a setting for. A bound, not a
// plan limit.
export const MAX_TOOL_EXPOSURES = 500;
// How far back the list looks for tools that were used.
const SEEN_DAYS = 30;
const MAX_SEEN = 200;

export const setToolExposureSchema = z.object({
  tool: z.string().trim().min(1).max(120),
  // The kinds the tool exposes. An empty list says it exposes nothing.
  // Null takes the setting away, and the caller or the name is used again.
  kinds: z.array(z.enum(EXPOSURE_KINDS)).max(EXPOSURE_KINDS.length).nullable(),
  actor: z.string().trim().min(1).max(120).optional(),
});
export type SetToolExposure = z.infer<typeof setToolExposureSchema>;

export interface ToolExposureView {
  tool: string;
  // What decisions on this tool are given now.
  kinds: ExposureKind[];
  source: 'set' | 'stated' | 'guessed' | 'none';
  // Who set it and when, for a tool an admin set.
  setBy: string | null;
  updatedAt: string | null;
  // How many decisions the tool had in the last thirty days.
  decisions: number;
}

// What an admin set for a tool, or null. Read by the decision pipeline and
// the simulator, so both see the same thing.
export async function toolExposureSetting(
  db: Db,
  tenantId: string,
  tool: string,
): Promise<string[] | null> {
  const [row] = await db
    .select({ kinds: toolExposures.kinds })
    .from(toolExposures)
    .where(and(eq(toolExposures.tenantId, tenantId), eq(toolExposures.tool, tool)));
  return row ? row.kinds : null;
}

// What each tool exposes, for an admin to see and correct (docs/adr/0047).
export class ToolExposureService {
  constructor(private readonly deps: { db: Db; clock: Clock; eventLog: EventLog }) {}

  // Every tool with a setting, and every tool used in the last thirty
  // days, with what its decisions are given now and where that comes from.
  async list(tenantId: string): Promise<ToolExposureView[]> {
    const since = new Date(this.deps.clock().getTime() - SEEN_DAYS * 24 * 3600 * 1000);
    const [settings, seen] = await Promise.all([
      this.deps.db
        .select()
        .from(toolExposures)
        .where(eq(toolExposures.tenantId, tenantId)),
      this.deps.db
        .select({
          tool: decisions.tool,
          n: sql<number>`count(*)::int`,
          // The exposure on the newest decision of the tool.
          latest: sql<unknown>`(array_agg(${decisions.exposure} order by ${decisions.createdAt} desc))[1]`,
        })
        .from(decisions)
        .where(and(eq(decisions.tenantId, tenantId), gte(decisions.createdAt, since)))
        .groupBy(decisions.tool)
        .orderBy(sql`count(*) desc`)
        .limit(MAX_SEEN),
    ]);

    const views = new Map<string, ToolExposureView>();
    for (const row of seen) {
      // What the newest decision was given, when it has one; otherwise
      // what the name says now.
      const stored = row.latest as { kinds?: unknown; source?: unknown } | null;
      const guessed = exposureOf(row.tool);
      const source =
        stored && typeof stored.source === 'string'
          ? (stored.source as ToolExposureView['source'])
          : guessed.source;
      views.set(row.tool, {
        tool: row.tool,
        kinds: stored ? exposureKindsOf(stored) : guessed.kinds,
        source,
        setBy: null,
        updatedAt: null,
        decisions: row.n,
      });
    }
    for (const s of settings) {
      views.set(s.tool, {
        tool: s.tool,
        kinds: exposureOf(s.tool, undefined, s.kinds).kinds,
        source: 'set',
        setBy: s.setBy,
        updatedAt: s.updatedAt.toISOString(),
        decisions: views.get(s.tool)?.decisions ?? 0,
      });
    }
    return [...views.values()].sort(
      (a, b) => b.decisions - a.decisions || a.tool.localeCompare(b.tool),
    );
  }

  // Sets what a tool exposes, or takes the setting away.
  async set(tenantId: string, input: SetToolExposure, actor: string): Promise<void> {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [before] = await tx
        .select({ kinds: toolExposures.kinds })
        .from(toolExposures)
        .where(
          and(eq(toolExposures.tenantId, tenantId), eq(toolExposures.tool, input.tool)),
        );
      if (input.kinds === null) {
        if (!before) return;
        await tx
          .delete(toolExposures)
          .where(
            and(eq(toolExposures.tenantId, tenantId), eq(toolExposures.tool, input.tool)),
          );
      } else {
        // In the fixed order, without repeats.
        const kinds = EXPOSURE_KINDS.filter((k) => input.kinds!.includes(k));
        if (!before) {
          const [count] = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(toolExposures)
            .where(eq(toolExposures.tenantId, tenantId));
          if ((count?.n ?? 0) >= MAX_TOOL_EXPOSURES) {
            throw new ConflictError(
              `An organisation can set this for at most ${MAX_TOOL_EXPOSURES} tools`,
            );
          }
        }
        await tx
          .insert(toolExposures)
          .values({ tenantId, tool: input.tool, kinds, setBy: actor, updatedAt: now })
          .onConflictDoUpdate({
            target: [toolExposures.tenantId, toolExposures.tool],
            set: { kinds, setBy: actor, updatedAt: now },
          });
      }
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'tool.exposure_set',
        decisionId: null,
        payload: {
          tool: input.tool,
          from: before ? before.kinds : null,
          to:
            input.kinds === null
              ? null
              : EXPOSURE_KINDS.filter((k) => input.kinds!.includes(k)),
          actor,
        },
      });
    });
  }
}
