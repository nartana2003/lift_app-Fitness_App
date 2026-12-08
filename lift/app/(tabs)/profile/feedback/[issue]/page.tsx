"use client";

import { use } from "react";
import { FeedbackThread } from "@/components/FeedbackForm";

export default function FeedbackThreadPage({ params }: { params: Promise<{ issue: string }> }) {
  const { issue } = use(params);
  // Plain digits only: "1e0", "0x5", "5.0" or " 5" are not issue numbers and show Message not found.
  return <FeedbackThread number={/^\d+$/.test(issue) ? Number(issue) : NaN} />;
}
