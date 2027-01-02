import { runAi } from "@/lib/ai/client";
import { aiFailure, aiOk, withAiClient } from "@/lib/ai/respond";
import { invalidRequest, readJsonBody } from "@/lib/ai/request";
import { MAX_BODY_BYTES, buildPrompt, parseResponseText, validateInput } from "@/lib/ai/log-food";

export const dynamic = "force-dynamic";
/** Images are decoded with Buffer. */
export const runtime = "nodejs";

/**
 * POST { photo: { media_type, data } } | { text, current?: [{ name, grams }], own?: [{ name, grams }] }
 * -> 200 { items: [{ name, food_id, item, own, grams, rough }] }: the foods of a meal from a
 * photo or a sentence, or the meal after a correction. It never holds nutrient values.
 * 503 {unavailable:true} with no key (search and manual add still work), 400/413
 * {error:"invalid_request"} for a bad or oversized body or image, and the shared AI
 * failure codes otherwise.
 */
export async function POST(req: Request): Promise<Response> {
  return withAiClient(async (client) => {
    const body = await readJsonBody(req, MAX_BODY_BYTES);
    if (!body.ok) return invalidRequest(body.status);
    const checked = validateInput(body.value);
    if (!checked.ok) return invalidRequest();

    const result = await runAi(client, buildPrompt(checked.input), "log-food");
    if (!result.ok) return aiFailure(result.reason);

    const foods = parseResponseText(result.text, checked.input);
    if (!foods) return aiFailure("error");
    return aiOk(foods);
  });
}
