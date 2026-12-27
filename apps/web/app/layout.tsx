import "@fontsource-variable/public-sans";
import "./globals.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Shell } from "../components/shell";

export const metadata: Metadata = { title: "Email intelligence", robots: { index: false } };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body><Shell>{children}</Shell></body>
    </html>
  );
}
