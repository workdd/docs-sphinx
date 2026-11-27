// docs-sphinx: ask authors scenario questions about their own documents and grade the answers.
import { chatClient, chatJson, extractJson, SphinxError } from "./llm.js";
import { parseQuestionBlocks } from "./blocks.js";
import { sectionsFromHtml, sectionsFromMarkdown } from "./sections.js";
import { PROMPTS } from "./prompts.js";

export { extractJson, parseQuestionBlocks, sectionsFromHtml, sectionsFromMarkdown, SphinxError };

// Bump when prompts change so callers can tell stored results apart.
export const PROMPT_VER = 6;

const MIN_TEXT = 200; // below this there is nothing to reason about
const MAX_TEXT = 24_000;

const str = (v) => (typeof v === "string" ? v.trim() : "");
const isQuestion = (x) => x && str(x.concept) && str(x.scenario) && str(x.rubric);
const newId = () => Math.random().toString(36).slice(2, 10);

// 공백과 문장부호를 빼고 비교한다. 작은 모델은 띄어쓰기나 기호를 조금씩 바꿔 옮긴다
const norm = (s) => String(s).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

// evidence 가 문서에 실제로 있는 문장인지 본다: 그대로 있거나, 6글자 조각의 70% 이상이 문서에 있으면 인정
export function grounded(evidence, text) {
  const e = norm(evidence);
  if (e.length < 8) return false;
  const t = typeof text === "string" ? norm(text) : text;
  if (t.includes(e)) return true;
  let hit = 0, total = 0;
  for (let i = 0; i + 6 <= e.length; i += 3) { total++; if (t.includes(e.slice(i, i + 6))) hit++; }
  return total > 0 && hit / total >= 0.7;
}

// 문서를 문장 단위로 나눈다 (근거 문장 바로잡기용)
function sentencesOf(text) {
  return String(text).split(/(?<=[.!?。])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length >= 10 && x.length <= 400);
}

// 모델이 근거 문장을 조금 바꿔 옮긴 경우, 문서에서 가장 비슷한 실제 문장으로 바꾼다. 비슷한 문장이 없으면 null
export function repairEvidence(evidence, sentences) {
  const e = norm(evidence);
  if (e.length < 8) return null;
  const grams = [];
  for (let i = 0; i + 4 <= e.length; i += 2) grams.push(e.slice(i, i + 4));
  let best = null, bestScore = 0;
  for (const s of sentences) {
    const n = norm(s);
    const hit = grams.filter((g) => n.includes(g)).length / grams.length;
    if (hit > bestScore) { best = s; bestScore = hit; }
  }
  return bestScore >= 0.35 ? best : null;
}

/**
 * @param {{ llm: { url: string, model: string, extraBody?: object, headers?: object, timeoutMs?: number },
 *           locale?: "ko", fetch?: typeof fetch }} options
 */
export function createSphinx({ llm, locale = "ko", focus = "", fetch: fetchFn } = {}) {
  if (!llm?.url || !llm?.model) throw new TypeError("llm.url and llm.model are required");
  const base = PROMPTS[locale];
  if (!base) throw new TypeError(`unsupported locale: ${locale}`);
  // focus: 질문 관점 (예: "ML 엔지니어가 알아야 할 설계 판단을 묻는다")
  const focusLine = focus ? `관점: ${focus}\n` : "";
  const P = { ...base, generate: base.generate.replace("{FOCUS}", focusLine), review: base.review.replace("{FOCUS}", focusLine) };
  const MAX_SECTIONS = 7;
  const chat = chatClient(llm, fetchFn);

  // sections: [{ title, text }] 를 주면 절마다 질문 하나 (최대 7개, 넘으면 긴 절부터, 순서는 문서 순서)
  async function generate({ title = "", text, sections = null, maxQuestions = 3 }) {
    const body = str(text);
    if (body.length < MIN_TEXT) return { questions: [], skipped: "too_short" };
    let picked = Array.isArray(sections)
      ? sections.map((x, i) => ({ i, title: str(x.title), text: str(x.text) })).filter((x) => x.text.length >= 80)
      : [];
    if (picked.length > MAX_SECTIONS) {
      const keep = new Set([...picked].sort((a, b) => b.text.length - a.text.length).slice(0, MAX_SECTIONS).map((x) => x.i));
      picked = picked.filter((x) => keep.has(x.i));
    }
    const bySection = picked.length >= 3;
    const n = bySection ? picked.length : Math.max(1, Math.min(maxQuestions, 5));
    let docText = body.slice(0, MAX_TEXT);
    if (bySection) {
      const per = Math.floor(MAX_TEXT / picked.length);
      docText = picked.map((x, k) => `[절 ${k + 1}] ${x.title}\n${x.text.slice(0, per)}`).join("\n\n");
    }
    const sys = P.generate.replace("{SECTION_RULE}", bySection ? P.sectionRule : P.wholeRule);

    // 질문 생성은 JSON 대신 줄 단위 형식으로 받는다. 근거 문장을 옮기다 문서 속 큰따옴표가 JSON 을 깨뜨리기 때문이다
    // 근거 문장이 문서에 있는 질문만 쓴다. 조금 바꿔 옮긴 근거는 문서의 실제 문장으로 바로잡는다.
    // 목표 개수보다 적으면 한 번 더 만들어 채운다 (최대 3번 호출)
    const normText = norm(body);
    const sents = sentencesOf(bySection ? picked.map((x) => x.text).join("\n") + "\n" + body : body);
    const target = n;
    const drafts = [];
    const seenQ = new Set();
    let parsed = false;
    for (let round = 0; round < 3 && drafts.length < target; round++) {
      const raw = await chat(sys, P.generateUser(title, docText, bySection ? n : n + 1), { temperature: round ? 0.5 : 0.3, maxTokens: 2400 });
      let qs = parseQuestionBlocks(raw);
      if (!qs.some(isQuestion)) {
        const j = extractJson(raw); // 형식을 어기고 JSON 으로 낸 경우
        qs = j && Array.isArray(j.questions) ? j.questions : [];
      }
      if (!qs.some(isQuestion)) continue;
      parsed = true;
      for (const x of qs.filter(isQuestion)) {
        let evidence = str(x.evidence);
        if (!grounded(evidence, normText)) evidence = repairEvidence(evidence || str(x.rubric), sents);
        if (!evidence) continue;
        const key = norm(x.scenario);
        if (seenQ.has(key)) continue;
        seenQ.add(key);
        drafts.push({
          concept: str(x.concept), scenario: str(x.scenario), rubric: str(x.rubric), evidence,
          section: bySection ? picked[Number.parseInt(x.section, 10) - 1]?.title || null : null,
        });
      }
    }
    if (!parsed) throw new SphinxError("bad_output", "LLM did not return questions in the expected format");
    if (!drafts.length) throw new SphinxError("no_questions", "No question was grounded in the document");

    const list = drafts.map((x, i) => `[${i}] 개념: ${x.concept}\n질문: ${x.scenario}\nrubric: ${x.rubric}\nevidence: ${x.evidence}`).join("\n\n");
    const review = await chatJson(chat, P.review, P.reviewUser(title, list), { maxTokens: 300 },
      (o) => Array.isArray(o.keep));
    // 검수가 고른 순서(중요한 것부터)대로 담는다. 절 모드는 문서 순서를 지킨다
    const order = bySection ? [...review.keep].filter(Number.isInteger).sort((a, b) => a - b) : review.keep;
    const seen = new Set();
    const questions = [];
    for (const i of order) {
      const x = Number.isInteger(i) ? drafts[i] : null;
      const key = x?.concept.toLowerCase();
      if (!x || seen.has(key) || questions.length >= n) continue;
      seen.add(key);
      questions.push({ id: newId(), ...x });
    }
    // 검수가 너무 많이 뺐으면 남은 초안으로 최소 개수(3개, 목표가 그보다 적으면 목표)를 채운다
    const minCount = Math.min(3, n);
    for (const x of drafts) {
      if (questions.length >= minCount) break;
      const key = x.concept.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      questions.push({ id: newId(), ...x });
    }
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
