import { downloadFromApi } from "@/lib/api";

const WINDOWS = new Set(["30", "90", "365"]);

// Downloads the evidence report for a framework from the backend's
// /v1/standards/:framework/report: the signed pack as one HTML document to
// read, print or save as a PDF. It is a download, so the browser never
// renders it on the dashboard's own address.
export async function GET(request: Request, ctx: RouteContext<"/standards/[framework]/report">) {
  const { framework } = await ctx.params;
  const window = new URL(request.url).searchParams.get("window") ?? "90";
  const days = WINDOWS.has(window) ? window : "90";
  return downloadFromApi(
    request,
    `/v1/standards/${encodeURIComponent(framework)}/report?window_days=${days}`,
    { type: "text/html; charset=utf-8", name: `riskbound-${framework}-report.html` },
    { 404: "No such framework." },
  );
}
