// Minimal OpenAI-compatible chat client plus a tolerant JSON extractor.

export class SphinxError extends Error {
  /** @param {"llm_unreachable"|"llm_error"|"bad_output"|"no_questions"} code */
  constructor(code, message) {
    super(message || code);
    this.name = "SphinxError";
    this.code = code;
  }
}

export function chatClient({ url, model, extraBody = {}, headers = {}, timeoutMs = 180_000 }, fetchFn = globalThis.fetch) {
  const endpoint = `${String(url).replace(/\/$/, "")}/v1/chat/completions`;
  return async function chat(system, user, { temperature = 0, maxTokens = 2500 } = {}) {
    const body = {
      model,
      temperature,
      max_tokens: maxTokens,
      ...extraBody,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    };
    let r;
    try {
      r = await fetchFn(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new SphinxError("llm_unreachable", `LLM request failed: ${e?.message || e}`);
    }
    if (!r.ok) throw new SphinxError("llm_error", `LLM returned HTTP ${r.status}`);
    const data = await r.json().catch(() => null);
    return String(data?.choices?.[0]?.message?.content ?? "");
  };
}

// Returns the first complete top-level JSON object in `text`, or null.
// Small models often wrap JSON in prose, add a stray brace, or repeat the answer.
export function extractJson(text) {
  const s = String(text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
  for (let start = s.indexOf("{"); start !== -1; start = s.indexOf("{", start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  return null;
}

// Calls the model and parses JSON; retries once when the reply is unusable.
export async function chatJson(chat, system, user, opts, valid = () => true) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const obj = extractJson(await chat(system, user, opts));
    if (obj && valid(obj)) return obj;
  }
  throw new SphinxError("bad_output", "LLM did not return the expected JSON");
}
