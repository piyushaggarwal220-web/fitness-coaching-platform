import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import "@/components/dev/dev-panel.css";
import { DevPanelRoot } from "@/components/dev/DevPanelRoot";
import { MetaPixel } from "@/components/analytics/MetaPixel";
import { PendingMetaPurchaseFlush } from "@/components/analytics/PendingMetaPurchaseFlush";
import { PhoneViewportLock } from "@/components/pwa/PhoneViewportLock";
import { PwaRegister } from "@/components/pwa/PwaRegister";
import { ChunkLoadRecovery } from "@/components/pwa/ChunkLoadRecovery";
import { SessionKeepalive } from "@/components/auth/SessionKeepalive";
import { RazorpayReturnCatch } from "@/components/payments/RazorpayReturnCatch";
import { ClientPortalRoot } from "@/components/ui/ClientPortalRoot";
import { initWhatsAppProvider } from "@/lib/notifications/whatsapp-provider";
import { BRAND_NAME, BRAND_TAGLINE } from "@/lib/brand";
import { PHONE_VIEWPORT_BOOTSTRAP } from "@/lib/phone-viewport";

initWhatsAppProvider();

// Self-hosted (variable font, latin subset) so builds do not depend on fetching Google Fonts.
const manrope = localFont({
  src: "../fonts/manrope-latin-wght-normal.woff2",
  variable: "--font-inter",
  display: "swap",
  weight: "200 800",
});

export const metadata: Metadata = {
  title: BRAND_NAME,
  description: BRAND_TAGLINE,
  applicationName: BRAND_NAME,
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: BRAND_NAME,
  },
  formatDetection: {
    telephone: false,
  },
  // Prefer .json — PWA Builder and many store tools look for /manifest.json.
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icon-192.png", sizes: "192x192", type: "image/png" }],
  },
  other: {
    "mobile-web-app-capable": "yes",
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  viewportFit: 'cover',
  themeColor: '#f4efe6',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={manrope.variable} data-scroll-behavior="smooth">
      <body>
        <script dangerouslySetInnerHTML={{ __html: PHONE_VIEWPORT_BOOTSTRAP }} />
        <ClientPortalRoot />
        {children}
        <SessionKeepalive />
        <RazorpayReturnCatch />
        <ChunkLoadRecovery />
        <PhoneViewportLock />
        <PwaRegister />
        <MetaPixel />
        <PendingMetaPurchaseFlush />
        <DevPanelRoot />
      </body>
    </html>
  );
}
