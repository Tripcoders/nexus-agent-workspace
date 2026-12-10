import type { Metadata } from "next";
import { JetBrains_Mono, Poppins } from "next/font/google";
import "./globals.css";

const poppins = Poppins({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-poppins", display: "swap" });
const jetBrainsMono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-jetbrains-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Nexus — Agent workspace",
  description: "A focused workspace for configuring AI agents, reviewing their work, and managing task instructions.",
  applicationName: "Nexus",
  icons: {
    icon: "/agents/nexus-logo.jpg",
  },
  robots: {
    index: false,
    follow: false,
    googleBot: {
      index: false,
      follow: false,
    },
  },
  openGraph: {
    type: "website",
    title: "Nexus — Agent workspace",
    description: "A focused workspace for configuring AI agents, reviewing their work, and managing task instructions.",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${poppins.variable} ${jetBrainsMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
