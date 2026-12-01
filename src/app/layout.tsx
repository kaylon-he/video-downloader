import type { Metadata } from "next";
import type React from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Video Downloader",
  description: "Self-hosted video downloader powered by yt-dlp",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="min-h-full flex flex-col selection:bg-[var(--color-brand-soft)] selection:text-[var(--color-brand-strong)]">
        {children}
      </body>
    </html>
  );
}
