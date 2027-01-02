"use client";

// The three dots on a logged meal's card: copy the whole meal to a day, or delete it.
import { useEffect, useId, useRef, useState } from "react";
import { DaySheet, Icon } from "./parts";

/** Room for the menu above the tab bar when the card is low on the screen. */
const MENU_SPACE = 170;

export function MealMenu({
  nameId,
  today,
  busy,
  onDuplicate,
  onDelete,
}: {
  /** The id of the element holding the meal's name, which describes the button. */
  nameId: string;
  today: string;
  busy: boolean;
  onDuplicate: (date: string) => void;
  onDelete: () => void;
}) {
  /** How far down the screen the open menu starts, or null when it is closed. */
  const [top, setTop] = useState<number | null>(null);
  const [copying, setCopying] = useState(false);
  const menu = top !== null;
  const menuId = useId();

  /** The open menu or sheet. Focus moves into it, and back to the dots when it closes. */
  const panel = useRef<HTMLDivElement>(null);
  const dots = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menu && !copying) return;
    const opener = dots.current;
    panel.current?.querySelector<HTMLElement>("[role=menuitem], input")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setTop(null);
      setCopying(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [menu, copying]);

  const item = "flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm";

  return (
    <>
      <button
        ref={dots}
        type="button"
        className="grid w-11 shrink-0 place-items-center text-muted disabled:opacity-50"
        aria-label="Meal options"
        aria-describedby={nameId}
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-controls={menu ? menuId : undefined}
        disabled={busy}
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setTop(Math.max(0, Math.min(box.top + box.height / 2 + 16, window.innerHeight - MENU_SPACE)));
        }}
      >
        <Icon name="dots" />
      </button>

      {menu && (
        <div className="fixed inset-0 z-[60]">
          <button type="button" aria-label="Close menu" className="absolute inset-0 cursor-default touch-none" onClick={() => setTop(null)} />
          <div className="relative mx-auto max-w-lg">
            <div ref={panel} id={menuId} role="menu" aria-label="Meal options" className="card absolute right-6 w-56 overflow-hidden shadow-lg" style={{ top }}>
              <button
                type="button"
                role="menuitem"
                className={item}
                onClick={() => {
                  setTop(null);
                  setCopying(true);
                }}
              >
                <Icon name="copy" />
                Duplicate
              </button>
              <button
                type="button"
                role="menuitem"
                className={`${item} border-t border-border text-bad`}
                onClick={() => {
                  setTop(null);
                  onDelete();
                }}
              >
                <Icon name="trash" />
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {copying && (
        <DaySheet
          title="Duplicate meal"
          action="Duplicate"
          panel={panel}
          today={today}
          disabled={busy}
          onClose={() => setCopying(false)}
          onPick={(day) => {
            setCopying(false);
            onDuplicate(day);
          }}
        />
      )}
    </>
  );
}
