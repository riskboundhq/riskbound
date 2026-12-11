import { downloadFromApi } from "@/lib/api";

// Enterprise: commercial licence, see ee/LICENSE.
//
// Downloads a signed claim file (`?claim=<id>`) or a cover's signed
// statement (`?statement=<cover id>`) from the backend (ADR 0044).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMUNITY = {
  402: "Cover and claims are part of Riskbound Enterprise. This server runs the Community edition.",
};

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const claim = query.get("claim");
  const statement = query.get("statement");
  if (claim && UUID.test(claim)) {
    return downloadFromApi(
      request,
      `/v1/insure/claims/${claim}/file?download=1`,
      { type: "application/json", name: `riskbound-claim-file-${claim}.json` },
      COMMUNITY,
    );
  }
  if (statement && UUID.test(statement)) {
    return downloadFromApi(
      request,
      `/v1/insure/covers/${statement}/statement?download=1`,
      { type: "application/json", name: `riskbound-cover-statement-${statement}.json` },
      COMMUNITY,
    );
  }
  return new Response("Name a claim or a statement.", { status: 400 });
}
