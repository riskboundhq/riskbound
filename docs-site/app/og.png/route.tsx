import { readFileSync } from "node:fs";
import path from "node:path";
import { ImageResponse } from "next/og";

// The social card for every page, drawn once at build time and written to
// out/og.png. A route rather than opengraph-image.tsx, so the file has an
// extension and any static host serves it as an image.
export const dynamic = "force-static";

const size = { width: 1200, height: 630 };

export function GET() {
  const logo = readFileSync(path.join(process.cwd(), "public/riskbound-logo.png")).toString(
    "base64",
  );
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "72px 80px",
        color: "#f4f1f2",
        background:
          "radial-gradient(ellipse 70% 60% at 50% 120%, rgba(238,17,64,0.55) 0%, rgba(238,17,64,0) 70%), #000",
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`data:image/png;base64,${logo}`} width={360} height={36} alt="" />
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div style={{ fontSize: 76, letterSpacing: "-0.04em", lineHeight: 1.05 }}>
          Documentation
        </div>
        <div style={{ fontSize: 30, color: "#b8b0b3", maxWidth: 1040, lineHeight: 1.4 }}>
          Policy checks, human approvals and signed evidence for AI agents.
        </div>
      </div>
    </div>,
    size,
  );
}
