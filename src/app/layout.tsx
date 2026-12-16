import type { Metadata } from "next";
import { Onest } from "next/font/google";
import { connection } from "next/server";
import "./globals.css";

const onest = Onest({ subsets: ["latin", "cyrillic"], variable: "--font-ui" });

export const metadata: Metadata = { title: "Central Platform", robots: { index: false, follow: false } };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // CSP nonce потребує динамічного рендеру кожної сторінки.
  await connection();
  return (
    <html lang="uk" className={onest.variable}>
      <body>{children}</body>
    </html>
  );
}
