import { downloadFromApi } from "@/lib/api";

const WINDOWS = new Set(["30", "90", "365"]);

// Downloads a signed standards pack from the backend's
// /v1/standards/:framework/export.
export async function GET(request: Request, ctx: RouteContext<"/standards/[framework]/export">) {
  const { framework } = await ctx.params;
  const window = new URL(request.url).searchParams.get("window") ?? "90";
  const days = WINDOWS.has(window) ? window : "90";
  return downloadFromApi(
    request,
    `/v1/standards/${encodeURIComponent(framework)}/export?window_days=${days}`,
    { type: "application/json", name: `riskbound-${framework}-pack.json` },
    { 404: "No such framework." },
  );
}
