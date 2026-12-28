import { runAi } from "@/lib/ai/client";
import { aiFailure, aiOk, withAiClient } from "@/lib/ai/respond";
import { invalidRequest, readJsonBody } from "@/lib/ai/request";
import { MAX_BODY_BYTES, buildPrompt, parseResponseText, validateInput } from "@/lib/ai/classify-exercise";

export const dynamic = "force-dynamic";

/**
 * POST { name } -> 200 { type, primary, secondary, equipment }: the exercise's
 * type ("Strength" | "Cardio" | null), muscle groups and equipment (or null),
 * clamped to the app's values. A name the model does not recognise answers
 * { type: null, primary: [], secondary: [], equipment: null }.
 * 503 {unavailable:true} only with no key (the New exercise form uses its
 * keyword rules, guessFromRules in lib/exerciseGuess.ts), 400/413 for a bad
 * body, and the shared AI failure codes otherwise (an unreachable Claude is
 * 502 {error:"error"}).
 */
export async function POST(req: Request): Promise<Response> {
  return withAiClient(async (client) => {
    const body = await readJsonBody(req, MAX_BODY_BYTES);
    if (!body.ok) return invalidRequest(body.status);
    const checked = validateInput(body.value);
    if (!checked.ok) return invalidRequest();

    const result = await runAi(client, buildPrompt(checked.input), "classify-exercise");
    // 503 {unavailable:true} from this route means only "no key" (the client
    // then stops asking for the session); Claude being unreachable is a 502.
    if (!result.ok) return aiFailure(result.reason === "unavailable" ? "error" : result.reason);

    const answer = parseResponseText(result.text);
    if (!answer) return aiFailure("error");
    return aiOk(answer);
  });
}
