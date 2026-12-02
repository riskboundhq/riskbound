import type { Metadata, Viewport } from "next";
import { Geist, JetBrains_Mono, Sora } from "next/font/google";
import Shell, { type SidebarSection } from "@/components/Shell";
import { NAV, pageUrl } from "@/lib/nav";
import {
  MARKETING_URL,
  OG_IMAGE,
  REPO_URL,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_URL,
} from "@/lib/site";
import "./globals.css";

// The marketing site's type: Sora for headings, Geist for text, JetBrains
// Mono for code. Downloaded at build time and served from this site.
const geist = Geist({
  subsets: ["latin"],
  weight: ["300", "400", "500"],
  variable: "--font-geist",
  display: "swap",
});
const sora = Sora({
  subsets: ["latin"],
  weight: ["300", "400"],
  variable: "--font-display",
  display: "swap",
});
const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "Riskbound documentation", template: "%s | Riskbound Docs" },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: { type: "website", siteName: SITE_NAME, locale: "en_US", images: [OG_IMAGE] },
  twitter: { card: "summary_large_image", images: [OG_IMAGE.url] },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

const sections: SidebarSection[] = NAV.map((s) => ({
  title: s.title,
  links: s.pages.map((p) => ({
    label: p.label,
    url: pageUrl(p.slug),
    enterprise: Boolean(p.enterprise),
  })),
}));

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${sora.variable} ${mono.variable}`}>
      <body>
        <Shell sections={sections} repoUrl={REPO_URL} marketingUrl={MARKETING_URL}>
          {children}
        </Shell>
      </body>
    </html>
  );
}
