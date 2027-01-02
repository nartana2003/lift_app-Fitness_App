import { cleanBarcode, productFromOff } from "@/lib/food/barcode";

export const dynamic = "force-dynamic";

const OFF = "https://world.openfoodfacts.org/api/v2/product";
const FIELDS = "product_name,brands,serving_size,serving_quantity,nutriments";

/**
 * GET ?code=<barcode> -> 200 { product } from Open Food Facts, 404 { error: "not_found" } when
 * it has no usable product, 400 { error: "invalid_code" } for a code that is not a barcode,
 * 429 { error: "busy" } when Open Food Facts is rate limiting (15 lookups a minute per IP
 * address, shared by everyone on this server) and 502 { error: "unavailable" } otherwise.
 * No key and no AI: the answer is the data of the database, never a guess.
 */
export async function GET(req: Request): Promise<Response> {
  const code = cleanBarcode(new URL(req.url).searchParams.get("code") ?? "");
  if (!code) return Response.json({ error: "invalid_code" }, { status: 400 });
  try {
    const res = await fetch(`${OFF}/${code}.json?fields=${FIELDS}`, {
      // Open Food Facts asks for an app name and version.
      headers: { "User-Agent": "Lift/1.0 (personal workout tracker)" },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 429) return Response.json({ error: "busy" }, { status: 429 });
    if (res.status === 404) return Response.json({ error: "not_found" }, { status: 404 });
    if (!res.ok) return Response.json({ error: "unavailable" }, { status: 502 });
    const product = productFromOff(await res.json(), code);
    return product ? Response.json({ product }) : Response.json({ error: "not_found" }, { status: 404 });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
}
