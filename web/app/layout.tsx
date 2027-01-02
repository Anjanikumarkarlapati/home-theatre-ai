import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans, UnifrakturCook } from "next/font/google";
import "./globals.css";

const cineqFraktur = UnifrakturCook({
  weight: "700",
  subsets: ["latin"],
  variable: "--font-cineq-fraktur",
  display: "swap",
});

const plusJakarta = Plus_Jakarta_Sans({
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-plus-jakarta",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  weight: ["400", "500", "600"],
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

const isStaticExport =
  process.env.HT_STATIC_EXPORT === "1" ||
  process.env.NEXT_PUBLIC_STATIC_EXPORT === "1" ||
  Boolean(basePath);

const STATIC_EXPORT_CSP =
  "default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' https://image.tmdb.org https://images.tmdb.org https://lh3.googleusercontent.com https://m.media-amazon.com https://img.youtube.com https://i.ytimg.com data: blob:; media-src 'self' blob:; connect-src 'self' https://home-theatre-ai.vercel.app https://*.neon.tech https://*.supabase.co wss://*.supabase.co https://*.onrender.com https://*.railway.app https://*.fly.dev https://*.run.app; worker-src 'self'; manifest-src 'self'; upgrade-insecure-requests";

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
      "8-mode Similar engine, Actor-by-Genre discovery, and OTT & Social Link-to-My-List sharing across Telugu, Hindi & English cinema.",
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
  themeColor: "#09090B",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`dark ${cineqFraktur.variable} ${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <meta name="referrer" content="no-referrer" />
        {isStaticExport && (
          <meta httpEquiv="Content-Security-Policy" content={STATIC_EXPORT_CSP} />
        )}
        <link rel="preconnect" href="https://image.tmdb.org" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;500;600;700&family=Noto+Sans+Malayalam:wght@400;500;600;700&family=Noto+Sans+Tamil:wght@400;500;600;700&family=Noto+Sans+Telugu:wght@400;500;600;700&display=swap"
        />
      </head>
      <body
        suppressHydrationWarning
        className="min-h-screen bg-[#09090B] font-sans text-[#F5F2EB] antialiased selection:bg-[#E6B84C]/35 selection:text-[#F5F2EB]"
      >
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
