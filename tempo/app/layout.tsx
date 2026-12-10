// tempo:styles:start
import "../../app/globals.css";
import "./globals.css";
// tempo:styles:end
import type { ReactNode } from "react";
import type { Metadata } from "next";
import { JetBrains_Mono, Poppins } from "next/font/google";

const poppins = Poppins({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-poppins", display: "swap" });

const jetBrainsMono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-jetbrains-mono", display: "swap" });

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${poppins.variable} ${jetBrainsMono.variable}`}>
      <head />
      <body>{children}</body>
    </html>
  );
}
