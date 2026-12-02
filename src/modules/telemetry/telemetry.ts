import { SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

// Spans through the OpenTelemetry API. With no provider registered, the API
// does nothing, so spans go nowhere unless OTEL_TRACES_EXPORTER is "otlp".
//
// What a span may carry is written down here, field by field. Request
// params, API keys, signatures and payloads never go into a span: params can
// hold customer data, and a trace backend is not evidence storage.

export const TELEMETRY = Symbol('TELEMETRY');

const TRACER = 'riskbound';

export function tracer() {
  return trace.getTracer(TRACER);
}

// Every attribute a decision span can have. Tests check spans against this.
export const DECISION_ATTRIBUTES = [
  'riskbound.tenant_id',
  'riskbound.decision_id',
  'riskbound.agent',
  'riskbound.tool',
  'riskbound.outcome',
  'riskbound.reasons',
  'riskbound.policy_version',
  'riskbound.error',
] as const;

export interface DecisionSummary {
  id: string;
  agent: string;
  tool: string;
  outcome: string;
  reasons: string[];
  policyVersion: number | null;
}

export function decisionAttributes(tenantId: string, d: DecisionSummary): Attributes {
  const attributes: Attributes = {
    'riskbound.tenant_id': tenantId,
    'riskbound.decision_id': d.id,
    'riskbound.agent': d.agent,
    'riskbound.tool': d.tool,
    'riskbound.outcome': d.outcome,
    'riskbound.reasons': [...d.reasons],
  };
  if (d.policyVersion !== null) attributes['riskbound.policy_version'] = d.policyVersion;
  return attributes;
}

// Marks a span as failed with the error's class name only. The message and
// stack are left out: they can quote input.
export function failSpan(span: Span, err: unknown): void {
  const name = err instanceof Error ? err.name : 'Error';
  span.setAttribute('riskbound.error', name);
  span.setStatus({ code: SpanStatusCode.ERROR, message: name });
}

export interface Telemetry {
  shutdown(): Promise<void>;
}

// Registers an exporting provider when configured, and nothing otherwise.
export function startTelemetry(exporter: 'none' | 'otlp'): Telemetry | null {
  if (exporter !== 'otlp') return null;
  const provider = new TracerProvider({
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  });
  trace.setGlobalTracerProvider(provider);
  console.warn('telemetry: exporting spans over OTLP');
  return { shutdown: () => provider.shutdown() };
}
