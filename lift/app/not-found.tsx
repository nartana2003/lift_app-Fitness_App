import Link from "next/link";
import { MessageScreen } from "@/components/MessageScreen";

export default function NotFound() {
  return (
    <MessageScreen title="Page not found" text="This page does not exist or was moved.">
      <Link href="/" className="btn-primary w-full">
        Go to Home
      </Link>
    </MessageScreen>
  );
}
