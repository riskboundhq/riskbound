import { downloadFromApi } from "@/lib/api";

// Downloads the tenant's evidence log as JSON lines, from the backend's
// /v1/events/export.
export function GET(request: Request) {
  return downloadFromApi(request, "/v1/events/export", {
    type: "application/x-ndjson",
    name: "riskbound-evidence.jsonl",
  });
}
