import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Home Theatre AI",
  description: "Smart TV & multi-device Indian OTT movie discovery with Taste Home, Muse serendipity, and household profiles.",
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
