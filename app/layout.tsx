import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Basil & Brass Headcount",
  description: "RSVP headcount for Basil & Brass events, Pune. Demo mode: virtual clock and in-app outbox.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
