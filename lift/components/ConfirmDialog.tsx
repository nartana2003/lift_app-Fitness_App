"use client";

import { useEffect, useId, useRef, useState } from "react";

export type ConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel: string;
  /** Defaults to "Cancel". */
  cancelLabel?: string;
  /** Shows the confirm button in the destructive colour. */
  destructive?: boolean;
};

type Request = ConfirmOptions & { resolve: (ok: boolean) => void };

let show: ((r: Request) => void) | null = null;
let pending: Request | null = null;

/**
 * In-app replacement for window.confirm: resolves true on confirm, false on cancel,
 * a tap outside or Escape. Needs <ConfirmDialogHost /> mounted (the root layout does).
 */
export function confirmDialog(o: ConfirmOptions): Promise<boolean> {
  if (!show) return Promise.reject(new Error("ConfirmDialogHost is not mounted"));
  const open = show;
  return new Promise((resolve) => {
    // A newer question replaces an open one; the old one counts as cancelled.
    pending?.resolve(false);
    pending = { ...o, resolve };
    open(pending);
  });
}

function settle(r: Request, ok: boolean) {
  r.resolve(ok);
  if (pending === r) pending = null;
}

/** The one confirmation card for the whole app: dimmed backdrop, title, a line of text, Cancel and the action. */
export function ConfirmDialogHost() {
  const [req, setReq] = useState<Request | null>(null);
  const titleId = useId();
  const bodyId = useId();
  const card = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  const close = (ok: boolean) => {
    if (!req) return;
    settle(req, ok);
    setReq(null);
  };

  useEffect(() => {
    show = setReq;
    return () => {
      show = null;
      pending?.resolve(false);
      pending = null;
    };
  }, []);

  useEffect(() => {
    if (!req) return;
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    cancel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        settle(req, false);
        return setReq(null);
      }
      if (e.key !== "Tab" || !card.current) return;
      const items = [...card.current.querySelectorAll<HTMLElement>("button")];
      const first = items[0];
      const last = items[items.length - 1];
      const inside = card.current.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      if (opener?.isConnected) opener.focus();
    };
  }, [req]);

  if (!req) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40" onClick={() => close(false)}>
      <div
        ref={card}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={req.body ? bodyId : undefined}
        className="card mx-4 w-full max-w-sm overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-1 px-5 pt-5 pb-4">
          <h2 id={titleId} className="text-lg font-bold">{req.title}</h2>
          {req.body && <p id={bodyId} className="text-sm text-muted">{req.body}</p>}
        </div>
        <div className="grid grid-cols-2 border-t border-border">
          <button ref={cancel} type="button" className="h-[52px] font-semibold" onClick={() => close(false)}>
            {req.cancelLabel ?? "Cancel"}
          </button>
          <button
            type="button"
            className={`h-[52px] border-l border-border font-semibold ${req.destructive ? "text-bad" : ""}`}
            onClick={() => close(true)}
          >
            {req.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
