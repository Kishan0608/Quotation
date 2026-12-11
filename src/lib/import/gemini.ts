import "server-only";
import { AI_MODEL, AI_MODELS, isFlash } from "./ai-prompt";
import { geminiTurn, retryAfterMs, waitFor } from "./gemini-limit";

const endpoint = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
/** Answers that pass in seconds: Google busy or a passing fault. */
const TRANSIENT = new Set([500, 502, 503, 504]);
/**
 * After a busy answer: the model to ask next and the wait before it (ms). The user's order once
 * (AI_MODELS), then the Lite models again: a busy Flash model is not asked twice (on 2026-12-08
 * 3.8 and 3.6 Flash answered "busy" every time, after up to 14 s, or not at all within 45 s).
 */
const LITES = AI_MODELS.filter((m) => !isFlash(m));
const BUSY_TRIES: { model: string; wait: number }[] = [...AI_MODELS.slice(1).map((model) => ({ model, wait: 0 })), ...LITES.map((model, k) => ({ model, wait: k ? 0 : 2_000 }))];
/** How long a try of a Flash model may take before the next model is asked, when the caller gives no tryMs. */
const FLASH_TRY_MS = 20_000;

/** Waits between the tries of a lane when it asks the same model again (see GeminiLane). */
const LANE_WAITS = [800, 1_500, 2_500, 3_500];

/** A lane's tries after its first model: each next model once, then its last model again (after a wait). */
function laneTries(models: string[]): { model: string; wait: number }[] {
  const out = models.slice(1).map((model) => ({ model, wait: 0 }));
  const last = models[models.length - 1];
  for (const wait of LANE_WAITS) if (out.length < LANE_WAITS.length) out.push({ model: last, wait });
  return out;
}

/** A piece of the question: text, or a file (a picture, a PDF) sent along with it. */
export type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };

/**
 * One read of several run side by side (a picture read by two models at once, the first good
 * answer kept): the models it asks, each in turn when the one before is busy (the last one is
 * asked again a few times), and a signal that cancels it (another read was done first).
 */
export type GeminiLane = { models: string[]; signal?: AbortSignal };

/**
 * One JSON answer from the AI (Gemini) for `text` (or text and files), shaped by `schema`. Null
 * when the AI is not set up; throws when the request fails (the caller decides what to do then).
 * `tryMs`: the most one try of a Flash model may take while another model is left to ask (a busy
 * Flash model hangs; default FLASH_TRY_MS, at most a third of `timeoutMs`). `lane`: the models to ask
 * (default: AI_MODELS in the user's order) and a signal that cancels the read.
 */
export async function geminiJson(system: string, text: string | GeminiPart[], schema: object, timeoutMs: number, thinking: "low" | "medium" = "medium", tryMs?: number, lane?: GeminiLane): Promise<unknown | null> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return null;
  const signal = lane?.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), lane.signal]) : AbortSignal.timeout(timeoutMs);
  const models = lane?.models.length ? lane.models : null;
  const tries = models ? laneTries(models) : BUSY_TRIES;
  const cap = Math.min(tryMs ?? FLASH_TRY_MS, Math.round(timeoutMs / 3));
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: typeof text === "string" ? [{ text }] : text }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, thinkingConfig: { thinkingLevel: thinking }, maxOutputTokens: 32_768 },
  });
  // In its turn under the free per-minute limit; when Google is busy (503 ...), the model is over
  // its quota (429) or the connection drops, the next model (another model's quota is its own);
  // with no other model left, once more after the wait Google asks for, until the time runs out.
  let res: Response | null = null;
  let answer = "";
  let model = models?.[0] ?? AI_MODEL;
  let waited429 = false;
  for (let busy = 0; ; ) {
    await geminiTurn(signal);
    let failed: unknown = null;
    const another = tries.slice(busy).some((t) => t.model !== model);
    try {
      // A Flash model that hangs is left for the next model; a Lite model, or the last model left,
      // runs until the whole time is up (a long list takes a while: cut off at 30 s twice on
      // 2026-12-08, the upload fell to OCR).
      const trySignal = isFlash(model) && another ? AbortSignal.any([signal, AbortSignal.timeout(cap)]) : signal;
      res = await fetch(endpoint(model), { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body, signal: trySignal });
      if (res.ok) answer = await res.text();
    } catch (e) {
      if (signal.aborted) throw e;
      failed = e;
    }
    if (res && !failed && res.status === 429 && !another && !waited429) {
      waited429 = true;
      await waitFor(await retryAfterMs(res), signal);
      continue;
    }
    if ((failed || (res && (TRANSIENT.has(res.status) || res.status === 429))) && busy < tries.length) {
      const slow = failed instanceof Error && failed.name === "TimeoutError";
      // A model that hangs or is over its quota: straight to another one.
      if (slow || res?.status === 429) while (busy < tries.length - 1 && tries[busy].model === model) busy++;
      console.warn(`AI ${model}: ${slow ? `no answer in ${Math.round(cap / 1000)} s` : failed ? "no connection" : `HTTP ${res?.status}`}, trying ${tries[busy].model}`);
      await res?.body?.cancel().catch(() => undefined);
      await waitFor(tries[busy].wait, signal);
      model = tries[busy++].model;
      continue;
    }
    if (failed) throw failed;
    break;
  }
  if (!res?.ok) throw new Error(`Gemini HTTP ${res?.status} (${model})`);
  const reply = JSON.parse(answer) as { candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
  const candidate = reply.candidates?.[0];
  if (candidate?.finishReason && candidate.finishReason !== "STOP") throw new Error(`Gemini gave no full answer (${candidate.finishReason})`);
  return JSON.parse((candidate?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join(""));
}
