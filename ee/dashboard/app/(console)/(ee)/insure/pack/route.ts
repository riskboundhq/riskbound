import { downloadFromApi } from "@/lib/api";

// Enterprise: commercial licence, see ee/LICENSE.
//
// Downloads the signed insurer pack from the backend's /v1/insure/pack.
export function GET(request: Request) {
  const days = Number(new URL(request.url).searchParams.get("window_days") ?? "90");
  const windowDays = Number.isInteger(days) && days >= 1 && days <= 365 ? days : 90;
  return downloadFromApi(
    request,
    `/v1/insure/pack?download=1&window_days=${windowDays}`,
    { type: "application/json", name: "riskbound-insurer-pack.json" },
    { 402: "Insure is part of Riskbound Enterprise. This server runs the Community edition." },
  );
}
