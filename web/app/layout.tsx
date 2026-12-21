import type { Metadata, Viewport } from "next";
import "./globals.css";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

export const metadata: Metadata = {
  title: "Home Theatre AI",
  description:
    "Smart TV & multi-device Indian OTT movie discovery with Taste Home, Personal Recommendations, and household profiles.",
  appleWebApp: {
    capable: true,
    title: "HomeTheatre",
    statusBarStyle: "black-translucent",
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
  themeColor: "#0e0d0b",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#0e0d0b] text-[#f0ebe1] antialiased selection:bg-[#e66c49]/30 selection:text-[#f0ebe1]">
        {children}
      </body>
    </html>
  );
}
