"use client";

import { CrashScreen } from "@/components/CrashScreen";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  return <CrashScreen error={error} retry={retry} />;
}
