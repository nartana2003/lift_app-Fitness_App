import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { RegisterSW } from "@/components/RegisterSW";
import { RestTimerAlerts } from "@/components/RestTimerAlerts";
import { WeekStartSync } from "@/components/WeekStartSync";
import { ConfirmDialogHost } from "@/components/ConfirmDialog";
import { themeInitScript } from "@/lib/theme";

// Inter is self-hosted from @fontsource-variable/inter so the build never downloads from Google.
// Same as the old next/font/google setup: latin variable file, weights 100 to 900, display swap.
const inter = localFont({
  src: "../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Lift",
  description: "Workout tracker",
  appleWebApp: { capable: true, title: "Lift", statusBarStyle: "default" },
  icons: { icon: "/icons/192", apple: "/icons/180" },
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // The inline script sets data-theme before paint, so <html> attributes differ from the server render.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className={`${inter.variable} font-sans antialiased`}>
        {children}
        <RegisterSW />
        <RestTimerAlerts />
        <WeekStartSync />
        <ConfirmDialogHost />
      </body>
    </html>
  );
}
