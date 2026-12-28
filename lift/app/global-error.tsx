"use client";

import { useEffect } from "react";
import "./globals.css";
import { CrashScreen } from "@/components/CrashScreen";
import { applyTheme, resolveTheme, THEME_STORAGE_KEY } from "@/lib/theme";

/** The root layout itself failed: this replaces it, so it brings its own <html>, styles and theme. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    try {
      applyTheme(document, resolveTheme(localStorage.getItem(THEME_STORAGE_KEY), matchMedia("(prefers-color-scheme: dark)").matches));
    } catch {} // storage blocked: the light theme stays
  }, []);
  return (
    <html lang="en">
      <body className="font-sans antialiased">
        <title>Lift</title>
        <CrashScreen error={error} retry={retry} />
      </body>
    </html>
  );
}
