import { downloadFromApi } from "@/lib/api";

// Downloads the signed file about one incident from the backend's
// /v1/incidents/:id/pack (ADR 0050): what the organisation wrote down, and
// every signed event about each decision in it. It is a download, so the
// browser never renders it on the dashboard's own address.
export async function GET(request: Request, ctx: RouteContext<"/incidents/[id]/pack">) {
  const { id } = await ctx.params;
  return downloadFromApi(
    request,
    `/v1/incidents/${encodeURIComponent(id)}/pack`,
    { type: "application/json; charset=utf-8", name: `riskbound-incident-${id}.json` },
    { 404: "No such incident." },
  );
}
