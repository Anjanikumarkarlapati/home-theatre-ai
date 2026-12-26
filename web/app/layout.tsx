import type { Metadata, Viewport } from "next";
import { UnifrakturCook } from "next/font/google";
import "./globals.css";

const cineqFraktur = UnifrakturCook({
  weight: "700",
  subsets: ["latin"],
  variable: "--font-cineq-fraktur",
  display: "swap",
});

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

const siteOrigin = (
  process.env.NEXT_PUBLIC_VERCEL_API_URL || "https://home-theatre-ai.vercel.app"
).replace(/\/+$/, "");

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin),
  title: {
    default: "CineQ — Smart Movie Discovery & OTT Companion",
    template: "%s · CineQ",
  },
  description:
    "Discover Telugu, Hindi, and English movies by mood, genre, cast, director, and verified Indian OTT availability across phone, laptop, and Smart TV.",
  keywords: [
    "CineQ",
    "Telugu movies OTT",
    "Hindi movies OTT",
    "English movies India",
    "mood movie finder",
    "watch list",
    "Smart TV remote",
  ],
  openGraph: {
    type: "website",
    siteName: "CineQ",
    title: "CineQ — Smart Movie Discovery & OTT Companion",
    description:
      "Color-coded mood & genre discovery, 6-dimension Similar engine, franchise finder, and Instagram-to-Watchlist sharing.",
    url: siteOrigin,
  },
  twitter: {
    card: "summary_large_image",
    title: "CineQ — Smart Movie Discovery",
    description:
      "Mood-based Telugu, Hindi & English OTT discovery across Phone, Laptop & Smart TV.",
  },
  appleWebApp: {
    capable: true,
    title: "CineQ",
    statusBarStyle: "black-translucent",
  },
  formatDetection: {
    telephone: false,
    address: false,
    email: false,
  },
  icons: {
    icon: [
      { url: `${basePath}/logo.svg`, type: "image/svg+xml" },
      { url: `${basePath}/pwa-192x192.png`, sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: `${basePath}/apple-touch-icon.png`, sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#141414",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`dark ${cineqFraktur.variable}`}>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Noto+Sans+Devanagari:wght@400;500;600;700&family=Noto+Sans+Malayalam:wght@400;500;600;700&family=Noto+Sans+Tamil:wght@400;500;600;700&family=Noto+Sans+Telugu:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
        />
      </head>
      <body className="min-h-screen bg-[#141414] font-sans text-[#FFFFFF] antialiased selection:bg-[#E50914]/40 selection:text-[#FFFFFF]">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "WebApplication",
              name: "CineQ",
              applicationCategory: "EntertainmentApplication",
              operatingSystem: "Web, Android, iOS, Android TV",
              url: siteOrigin,
              description:
                "Mood & genre movie discovery across Telugu, Hindi, and English Indian OTT platforms with Phone Mic NLU and Smart TV QR sync.",
            }).replace(/</g, "\\u003c"),
          }}
        />
        {children}
      </body>
    </html>
  );
}
