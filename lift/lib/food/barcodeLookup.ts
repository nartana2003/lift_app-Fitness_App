"use client";

// Looks a barcode up: the copy kept on this phone first, else Open Food Facts through our
// server (/api/food/barcode). Open Food Facts allows 15 lookups a minute per IP address, so
// each product found is kept here and not asked for again, unless it had no serving size
// or 100 g for one: it may have been corrected since.
import { cleanBarcode, hasServing, type Product } from "./barcode";

export type Lookup = { ok: true; product: Product } | { ok: false; reason: "invalid" | "not_found" | "busy" | "unavailable" };

const KEY = "lift:barcodes";
const KEEP = 200;

function read(): Record<string, Product> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function keep(code: string, product: Product) {
  try {
    const all = read();
    delete all[code];
    // The newest last: the oldest go first once there are too many.
    const entries = Object.entries({ ...all, [code]: product }).slice(-KEEP);
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage full or blocked: the lookup still works, it is just asked for again next time.
  }
}

export async function lookupBarcode(text: string): Promise<Lookup> {
  const code = cleanBarcode(text);
  if (!code) return { ok: false, reason: "invalid" };
  const kept = read()[code];
  if (kept && hasServing(kept)) return { ok: true, product: kept };
  const asked = await askServer(code);
  return !asked.ok && kept ? { ok: true, product: kept } : asked;
}

async function askServer(code: string): Promise<Lookup> {
  try {
    const res = await fetch(`/api/food/barcode?code=${code}`);
    if (res.status === 404) return { ok: false, reason: "not_found" };
    if (res.status === 429) return { ok: false, reason: "busy" };
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const { product } = (await res.json()) as { product?: Product };
    if (!product || product.id !== `off:${code}`) return { ok: false, reason: "unavailable" };
    keep(code, product);
    return { ok: true, product };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
