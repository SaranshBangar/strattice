import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import "@fontsource/archivo/600.css";
import "@fontsource/archivo/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { MainContainer } from "@/components/MainContainer";
import { ToastProvider } from "@/components/Toast";
import { LearningModeProvider } from "@/components/LearningModeProvider";
import { Walkthrough } from "@/components/Walkthrough";
import { JsonLd } from "@/components/JsonLd";
import {
  SITE_URL,
  SITE_NAME,
  SITE_DESCRIPTION,
  SITE_KEYWORDS,
  organizationSchema,
  websiteSchema,
} from "@/lib/seo";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Strattice · Auto Crypto Trading",
    template: "%s · Strattice",
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: SITE_KEYWORDS,
  authors: [{ name: SITE_NAME, url: SITE_URL }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  category: "finance",
  alternates: { canonical: "/" },
  // Search Console / Bing Webmaster ownership tokens. Set the env vars in the
  // deploy environment to emit the verification <meta> tags; without them these
  // resolve to undefined and Next omits the tags entirely (no empty meta).
  verification: {
    google: process.env.GOOGLE_SITE_VERIFICATION || undefined,
    other: process.env.BING_SITE_VERIFICATION
      ? { "msvalidate.01": process.env.BING_SITE_VERIFICATION }
      : {},
  },
  // Give crawlers explicit permission for the rich SERP treatments (large image
  // previews, full text snippets) instead of the conservative defaults.
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  openGraph: {
    siteName: SITE_NAME,
    type: "website",
    locale: "en_IN",
    url: SITE_URL,
    title: "Strattice · Auto Crypto Trading",
    description: SITE_DESCRIPTION,
    // 1200x630 branded card generated at /opengraph-image (see opengraph-image.tsx).
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: "Strattice: algorithmic trading on your own CoinDCX or Binance account",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Strattice · Auto Crypto Trading",
    description: SITE_DESCRIPTION,
    images: ["/opengraph-image"],
  },
  // Google's SERP favicon crawler requests /favicon.ico directly and wants a
  // square raster that's a multiple of 48px; browsers prefer the SVG. We list
  // the .ico first (classic fallback), then the SVG, then rasters down from 96px
  // so every consumer - Google, Safari, legacy browsers - finds a size it takes.
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon-96.png", sizes: "96x96", type: "image/png" },
      { url: "/favicon-48.png", sizes: "48x48", type: "image/png" },
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16.png", sizes: "16x16", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = { themeColor: "#0a0a0a" };

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        {/* Site-wide structured data: identifies the brand + site to crawlers. */}
        <JsonLd schema={organizationSchema()} />
        <JsonLd schema={websiteSchema()} />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-accent focus:px-3 focus:py-1.5 focus:text-sm focus:font-medium focus:text-accent-ink"
        >
          Skip to content
        </a>
        <ToastProvider>
          <LearningModeProvider>
          <Walkthrough />
          <Nav />
          <MainContainer>{children}</MainContainer>
          <footer className="mt-20 bg-inset/70">
            <div className="mx-auto max-w-5xl space-y-8 px-4 py-12">
              <div className="flex flex-wrap items-start justify-between gap-6">
                <div>
                  <span className="font-display text-sm font-semibold tracking-tight text-dim">
                    stra<span className="text-accent">tt</span>ice
                  </span>
                  <p className="mt-1 max-w-xs text-xs leading-relaxed text-muted">
                    Automated spot strategies on your own CoinDCX or Binance
                    account.
                  </p>
                </div>
                <dl className="grid grid-cols-1 gap-x-10 gap-y-2 font-mono text-[11px] sm:grid-cols-3">
                  {(
                    [
                      ["custody", "never held by us"],
                      ["default mode", "Practice Mode"],
                      ["stop anytime", "one click, under 1 min"],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k}>
                      <dt className="uppercase tracking-[0.15em] text-faint">
                        {k}
                      </dt>
                      <dd className="mt-0.5 text-dim">{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div className="space-y-3">
                <p className="max-w-3xl text-[11px] leading-relaxed text-faint">
                  Strattice is a software tool, not financial advice; you trade
                  at your own risk. Crypto is volatile and automated strategies
                  can lose money, and past results never guarantee future
                  returns. Strattice never holds funds: trades run directly on
                  your CoinDCX or Binance account, paying normal exchange fees,
                  GST, and TDS. Start in Practice Mode.
                </p>
                <nav className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px]">
                  <Link
                    href="/demo"
                    className="text-faint underline-offset-2 hover:text-dim hover:underline"
                  >
                    Demo
                  </Link>
                  <Link
                    href="/glossary"
                    className="text-faint underline-offset-2 hover:text-dim hover:underline"
                  >
                    Glossary
                  </Link>
                  <Link
                    href="/terms"
                    className="text-faint underline-offset-2 hover:text-dim hover:underline"
                  >
                    Terms
                  </Link>
                  <Link
                    href="/privacy"
                    className="text-faint underline-offset-2 hover:text-dim hover:underline"
                  >
                    Privacy
                  </Link>
                  <a
                    href="https://github.com/SaranshBangar/strattice"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-faint underline-offset-2 hover:text-dim hover:underline"
                  >
                    GitHub
                  </a>
                  <a
                    href="https://www.linkedin.com/in/saransh-bangar/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-faint underline-offset-2 hover:text-dim hover:underline"
                  >
                    LinkedIn
                  </a>
                  <a
                    href="https://x.com/SaranshBangar"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-faint underline-offset-2 hover:text-dim hover:underline"
                  >
                    X
                  </a>
                </nav>
              </div>
            </div>
          </footer>
          </LearningModeProvider>
        </ToastProvider>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
