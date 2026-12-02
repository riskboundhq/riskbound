import type { Framework } from '../types';
import { aiuc1 } from './aiuc-1';
import { euAiAct } from './eu-ai-act';
import { iso42001 } from './iso-42001';
import { mitreAtlas } from './mitre-atlas';
import { nistAiRmf } from './nist-ai-rmf';
import { owaspAgentic } from './owasp-agentic';

// Every framework Riskbound maps, in the order the dashboard lists them.
export const FRAMEWORKS: readonly Framework[] = [
  nistAiRmf,
  iso42001,
  euAiAct,
  owaspAgentic,
  mitreAtlas,
  aiuc1,
];

export function findFramework(id: string): Framework | undefined {
  return FRAMEWORKS.find((f) => f.id === id);
}
