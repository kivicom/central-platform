import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";

export const metadata: Metadata = { title: "Central Platform", robots: { index: false, follow: false } };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // CSP nonce потребує динамічного рендеру кожної сторінки.
  await connection();
  return (
    <html lang="uk">
      <body>{children}</body>
    </html>
  );
}
