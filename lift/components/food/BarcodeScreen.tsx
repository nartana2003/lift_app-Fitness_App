"use client";

// Log a packaged food by its barcode: scan it with the camera, read it from a photo or
// type the number. The product comes from Open Food Facts (lib/food/barcodeLookup.ts); the
// values on the label are never guessed. Log it stores the meal at once.
import { useEffect, useRef, useState } from "react";
import { fmtValue, typedNumber } from "@/lib/food/day";
import { labelProblem, startGrams, type Product } from "@/lib/food/barcode";
import { lookupBarcode, type Lookup } from "@/lib/food/barcodeLookup";
import { readCode } from "@/lib/food/scan";
import { Icon, Screen } from "./parts";

const MAX_GRAMS = 10_000;

const REASON: Record<Exclude<Lookup, { ok: true }>["reason"], string> = {
  invalid: "That is not a barcode number. Check the digits on the pack.",
  not_found: "No product with that barcode, or it lists no calories. Try a photo of the meal, or add the food by hand.",
  busy: "The barcode database is busy. Wait a minute and try again.",
  unavailable: "Could not reach the barcode database. Check your connection and try again.",
};

const scaled = (product: Product, key: "kcal" | "protein" | "carbs" | "fat", grams: number) => {
  const v = product.per100[key];
  return v === undefined ? undefined : (v * grams) / 100;
};

export function BarcodeScreen({
  busy,
  error,
  lastGrams,
  onLog,
  onWrongProduct,
  onBack,
}: {
  busy: boolean;
  error: string;
  /** Grams the product was logged at last time, if it was. */
  lastGrams: (id: string) => number | undefined;
  onLog: (product: Product, grams: number) => void;
  onWrongProduct: (photo: File) => void;
  onBack: () => void;
}) {
  const [product, setProduct] = useState<Product | null>(null);
  const [message, setMessage] = useState("");
  const [looking, setLooking] = useState(false);
  const [typed, setTyped] = useState("");
  const [amount, setAmount] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const searching = useRef(false);

  async function find(text: string) {
    if (searching.current) return;
    searching.current = true;
    setLooking(true);
    setMessage("");
    const found = await lookupBarcode(text);
    searching.current = false;
    setLooking(false);
    if (found.ok) {
      setProduct(found.product);
      setAmount(String(startGrams(found.product, lastGrams(found.product.id))));
    } else setMessage(REASON[found.reason]);
  }

  // The camera runs while there is no product on screen.
  useEffect(() => {
    if (product) return;
    let live = true;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scan = async () => {
      const el = video.current;
      if (live && el && el.readyState >= 2 && !searching.current) {
        try {
          const code = await readCode(el);
          if (live && code) return void find(code);
        } catch {
          if (live) setMessage("Scanning is not available here. Type the number or use a photo.");
          return;
        }
      }
      if (live) timer = setTimeout(scan, 250);
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      } catch {
        if (live) setMessage("The camera is not available. Type the number or use a photo.");
        return;
      }
      if (!live || !video.current) return stream.getTracks().forEach((t) => t.stop());
      video.current.srcObject = stream;
      void video.current.play().catch(() => {});
      timer = setTimeout(scan, 250);
    })();
    return () => {
      live = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [product]);

  async function fromPhoto(file: File) {
    setMessage("");
    try {
      const code = await readCode(await createImageBitmap(file));
      if (code) await find(code);
      else setMessage("No barcode found in that photo. Move closer and keep it flat, or type the number.");
    } catch {
      setMessage("Could not read that photo. Type the number instead.");
    }
  }

  const grams = typedNumber(amount);
  const valid = grams !== undefined && grams >= 1 && grams <= MAX_GRAMS;
  const step = (by: number) => setAmount(String(Math.min(MAX_GRAMS, Math.max(1, Math.round(((grams ?? 0) + by) * 10) / 10))));

  if (product) {
    const g = valid ? grams : 0;
    const kcal = scaled(product, "kcal", g);
    const problem = labelProblem(product.per100);
    return (
      <Screen title="Barcode" onBack={() => setProduct(null)}>
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-lg font-bold">{product.name}</h3>
              <p className="text-sm text-muted">
                {product.brand && `${product.brand}, `}
                {product.serving ? `1 serving is ${Math.round(product.serving * 10) / 10} g` : "no serving size listed, check the pack"}
              </p>
            </div>
            <b className="whitespace-nowrap text-lg">{kcal === undefined ? "" : `${Math.round(kcal)} kcal`}</b>
          </div>
          {problem && (
            <p role="alert" className="card rounded-xl p-3 text-sm">
              <b className="block">These numbers look wrong</b>
              {problem} Check the pack before you log it, or take a photo instead.
            </p>
          )}
          <div className="grid grid-cols-3 gap-2">
            {(["protein", "carbs", "fat"] as const).map((k) => (
              <div key={k} className="card rounded-xl p-3">
                <p className="text-xs capitalize text-muted">{k}</p>
                <p className="font-bold">{scaled(product, k, g) === undefined ? "Not listed" : `${fmtValue(k, scaled(product, k, g))} g`}</p>
              </div>
            ))}
          </div>
          {!product.listsVitamins && <p className="text-sm text-muted">This label does not list vitamins or minerals, so they will not count for this one.</p>}
          <div className="flex items-center justify-center gap-2">
            <button type="button" className="grid size-11 place-items-center rounded-xl bg-surface-2" aria-label="Less" onClick={() => step(-(product.serving ? Math.min(product.serving, 10) : 10))}>
              <Icon name="minus" />
            </button>
            <input inputMode="decimal" aria-label="Amount in grams" className="field-compact w-24 text-center" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <span className="text-muted">g</span>
            <button type="button" className="grid size-11 place-items-center rounded-xl bg-surface-2" aria-label="More" onClick={() => step(product.serving ? Math.min(product.serving, 10) : 10)}>
              <Icon name="plus" />
            </button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          )}
          <button type="button" className="btn-primary w-full" disabled={!valid || busy} onClick={() => valid && onLog(product, grams)}>
            Log it
          </button>
          <label className="relative block min-h-11 cursor-pointer text-center text-sm font-semibold leading-[2.75rem] underline focus-within:ring-2 focus-within:ring-accent">
            Wrong product? Take a photo
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) onWrongProduct(file);
              }}
            />
          </label>
          <p className="text-xs text-muted">Product data from Open Food Facts, under the Open Database Licence. It is entered by volunteers, so check it against the pack.</p>
        </div>
      </Screen>
    );
  }

  return (
    <Screen title="Barcode" onBack={onBack}>
      <div className="relative aspect-[4/3] overflow-hidden rounded-2xl bg-black">
        <video ref={video} muted playsInline aria-label="Camera" className="size-full object-cover" />
        <div aria-hidden className="pointer-events-none absolute inset-8 rounded-lg border-2 border-dashed border-white/70" />
      </div>
      <p role="status" className="text-center text-sm text-muted">
        {looking ? "Looking it up" : "Point the camera at the barcode"}
      </p>
      {message && (
        <p role="alert" className="text-sm">
          {message}
        </p>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void find(typed);
        }}
      >
        <input inputMode="numeric" aria-label="Barcode number" placeholder="Or type the number" className="field min-w-0 flex-1" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" className="btn-primary" disabled={!typed.trim() || looking}>
          Look up
        </button>
      </form>
      <label className="relative block min-h-11 cursor-pointer text-center text-sm font-semibold leading-[2.75rem] underline focus-within:ring-2 focus-within:ring-accent">
        Use a photo of the barcode
        <input
          type="file"
          accept="image/*"
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void fromPhoto(file);
          }}
        />
      </label>
    </Screen>
  );
}
