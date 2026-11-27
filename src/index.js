// docs-sphinx: ask authors scenario questions about their own documents and grade the answers.
import { chatClient, chatJson, extractJson, SphinxError } from "./llm.js";
import { PROMPTS } from "./prompts.js";

export { extractJson, SphinxError };

// Bump when prompts change so callers can tell stored results apart.
export const PROMPT_VER = 3;

const MIN_TEXT = 200; // below this there is nothing to reason about
const MAX_TEXT = 24_000;

const str = (v) => (typeof v === "string" ? v.trim() : "");
const isQuestion = (x) => x && str(x.concept) && str(x.scenario) && str(x.rubric);
const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * @param {{ llm: { url: string, model: string, extraBody?: object, headers?: object, timeoutMs?: number },
 *           locale?: "ko", fetch?: typeof fetch }} options
 */
export function createSphinx({ llm, locale = "ko", fetch: fetchFn } = {}) {
  if (!llm?.url || !llm?.model) throw new TypeError("llm.url and llm.model are required");
  const P = PROMPTS[locale];
  if (!P) throw new TypeError(`unsupported locale: ${locale}`);
  const chat = chatClient(llm, fetchFn);

  async function generate({ title = "", text, maxQuestions = 3 }) {
    const body = str(text);
    if (body.length < MIN_TEXT) return { questions: [], skipped: "too_short" };
    const n = Math.max(1, Math.min(maxQuestions, 5));

    const gen = await chatJson(chat, P.generate, P.generateUser(title, body.slice(0, MAX_TEXT), n),
      { temperature: 0.3, maxTokens: 3000 },
      (o) => Array.isArray(o.questions) && o.questions.some(isQuestion));
    const drafts = gen.questions.filter(isQuestion).map((x) => ({
      concept: str(x.concept), scenario: str(x.scenario), rubric: str(x.rubric), evidence: str(x.evidence),
    }));

    const list = drafts.map((x, i) => `[${i}] 개념: ${x.concept}\n질문: ${x.scenario}\nrubric: ${x.rubric}\nevidence: ${x.evidence}`).join("\n\n");
    const review = await chatJson(chat, P.review, P.reviewUser(title, list), { maxTokens: 300 },
      (o) => Array.isArray(o.keep));
    const keep = new Set(review.keep.filter((i) => Number.isInteger(i)));

    const seen = new Set();
    const questions = [];
    drafts.forEach((x, i) => {
      const key = x.concept.toLowerCase();
      if (!keep.has(i) || seen.has(key) || questions.length >= n) return;
      seen.add(key);
      questions.push({ id: newId(), ...x });
    });
    if (!questions.length) throw new SphinxError("no_questions", "No usable questions survived review");
    return { questions, skipped: null };
  }

  async function grade({ question, answer, reason = "" }) {
    const out = await chatJson(chat, P.grade, P.gradeUser(question, str(answer), str(reason)), { maxTokens: 200 },
      (o) => o.verdict === "pass" || o.verdict === "fail");
    return { verdict: out.verdict, feedback: str(out.feedback) };
  }

  async function followUp({ question, previousAnswer = "" }) {
    const out = await chatJson(chat, P.followUp, P.followUpUser(question, str(previousAnswer)),
      { temperature: 0.3, maxTokens: 800 },
      (o) => str(o.scenario) && str(o.rubric));
    return {
      id: newId(), concept: question.concept,
      scenario: str(out.scenario), rubric: str(out.rubric), evidence: str(out.evidence) || question.evidence,
    };
  }

  return { generate, grade, followUp };
}
