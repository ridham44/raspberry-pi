import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import Nav from "@/components/Nav";
import { ToastProvider } from "@/components/ui/Toast";
import { PrefsProvider } from "@/lib/prefs";
import { NotificationsProvider } from "@/lib/notifications";
import { MeProvider } from "@/lib/me";
import CompanyGate from "@/components/CompanyGate";
import { themeScript } from "@/lib/theme";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "NetraIQ", template: "%s · NetraIQ" },
  description: "NetraIQ: AI video analytics for workplaces: team behaviour, safety notifications and reports.",
  icons: { icon: "/netraiq-mark-256.png", apple: "/netraiq-mark-256.png" },
};
export const viewport: Viewport = {
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#ffffff" }, { media: "(prefers-color-scheme: dark)", color: "#12151c" }],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body className="min-h-screen">
        <PrefsProvider>
        <MeProvider>
        <NotificationsProvider>
        <ToastProvider>
          <Nav />
          <div className="lg:pl-64">
            <main className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8"><CompanyGate>{children}</CompanyGate></main>
          </div>
        </ToastProvider>
        </NotificationsProvider>
        </MeProvider>
        </PrefsProvider>
      </body>
    </html>
  );
}
