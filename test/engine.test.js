import { test } from "node:test";
import assert from "node:assert/strict";
import { createSphinx, extractJson, SphinxError, PROMPT_VER } from "../src/index.js";

const LONG = "The cache is invalidated on every write because readers must never see stale prices. ".repeat(10);

// Fake OpenAI-compatible endpoint. Review calls ("검수자") take replies that start with {"keep"; every other
// call takes the rest in order. An empty generation queue answers with no questions.
function fakeFetch(replies) {
  const calls = [];
  const review = replies.filter((r) => typeof r === "string" && r.startsWith('{"keep"'));
  const rest = replies.filter((r) => !(typeof r === "string" && r.startsWith('{"keep"')));
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const isReview = body.messages[0].content.includes("검수자");
    const next = isReview ? review.shift() : rest.shift();
    if (next === undefined && isReview) throw new Error("unexpected review call");
    if (next instanceof Response) return next;
    return Response.json({ choices: [{ message: { content: next ?? "" } }] });
  };
  fn.calls = calls;
  fn.review = () => calls.find((c) => c.body.messages[0].content.includes("검수자"));
  return fn;
}

const q = (concept, i = 0, evidence = "readers must never see stale prices") => ({ concept, scenario: `Why ${concept}? (${i})`, rubric: `r ${concept}`, evidence });
const make = (replies, opts = {}) => {
  const fetch = fakeFetch(replies);
  const sphinx = createSphinx({ llm: { url: "http://localhost:8000/", model: "my-model", ...opts }, fetch });
  return { sphinx, fetch };
};

test("PROMPT_VER is exported", () => {
  assert.equal(PROMPT_VER, 6);
});

test("extractJson reads the first complete object only", () => {
  assert.deepEqual(extractJson('{"a":1}}\nassistant\n{"a":2}'), { a: 1 });
  assert.deepEqual(extractJson('<think>{"no":1}</think>{"q":[]}'), { q: [] });
  assert.deepEqual(extractJson('Sure: {"s":"a } inside string"} trailing'), { s: "a } inside string" });
  assert.equal(extractJson("none"), null);
  assert.equal(extractJson('{"broken": '), null);
});

test("generate skips short text without calling the LLM", async () => {
  const { sphinx, fetch } = make([]);
  assert.deepEqual(await sphinx.generate({ title: "t", text: "short" }), { questions: [], skipped: "too_short" });
  assert.equal(fetch.calls.length, 0);
});

test("generate runs a review pass, drops duplicate concepts, caps the count", async () => {
  const gen = JSON.stringify({ questions: [q("cache", 0), q("cache", 1), q("locking", 2), q("ttl", 3), q("retry", 4)] });
  const { sphinx, fetch } = make([gen, '{"keep":[0,1,2,3,4]}'], { extraBody: { stop: ["<|stop|>"] } });
  const out = await sphinx.generate({ title: "Cache design", text: LONG, maxQuestions: 3 });
  assert.equal(out.skipped, null);
  assert.equal(out.questions.length, 3);
  assert.deepEqual(out.questions.map((x) => x.concept), ["cache", "locking", "ttl"]);
  for (const x of out.questions) assert.ok(x.id && x.scenario && x.rubric && x.evidence);
  assert.equal(fetch.calls.length, 2); // enough drafts on the first round: no extra generation
  assert.equal(fetch.calls[0].url, "http://localhost:8000/v1/chat/completions");
  assert.equal(fetch.calls[0].body.model, "my-model");
  assert.deepEqual(fetch.calls[0].body.stop, ["<|stop|>"]);
  assert.match(fetch.calls[0].body.messages[1].content, /Cache design/);
  // the review call sees the numbered questions
  assert.match(fetch.review().body.messages[1].content, /\[0\]/);
});

test("generate keeps only what the review pass keeps", async () => {
  const gen = JSON.stringify({ questions: [q("a"), q("b"), q("c")] });
  const { sphinx } = make([gen, '{"keep":[2]}']);
  const out = await sphinx.generate({ title: "t", text: LONG });
  // review order first, then filled from the remaining drafts up to 3
  assert.deepEqual(out.questions.map((x) => x.concept), ["c", "a", "b"]);
});

test("generate follows the review order and drops questions whose evidence is not in the text", async () => {
  const gen = JSON.stringify({ questions: [q("a"), q("made-up", 1, "the system uses a graph database for speed"), q("b"), q("spaced", 3, "Readers  must never,see stale  prices!")] });
  const { sphinx, fetch } = make([gen, '{"keep":[2,0,1]}']);
  const out = await sphinx.generate({ title: "t", text: LONG });
  // the review only sees grounded drafts: a, b, spaced -> indices 0,1,2; keep [2,0,1] puts spaced first
  assert.deepEqual(out.questions.map((x) => x.concept), ["spaced", "a", "b"]);
  assert.doesNotMatch(fetch.review().body.messages[1].content, /made-up/);
});

test("grounded accepts small spacing and punctuation changes but not new sentences", async () => {
  const { grounded } = await import("../src/index.js");
  assert.equal(grounded("readers must never see stale prices", LONG), true);
  assert.equal(grounded("Readers  must never,see stale  prices!", LONG), true);
  assert.equal(grounded("the system uses a graph database for speed", LONG), false);
  assert.equal(grounded("short", LONG), false);
});

test("focus is injected into generate and review prompts", async () => {
  const fetch = fakeFetch([JSON.stringify({ questions: [q("a")] }), '{"keep":[0]}']);
  const s = createSphinx({ llm: { url: "http://x", model: "m" }, focus: "ML 엔지니어 관점", fetch });
  await s.generate({ title: "t", text: LONG });
  assert.match(fetch.calls[0].body.messages[0].content, /관점: ML 엔지니어 관점/);
  assert.match(fetch.review().body.messages[0].content, /관점: ML 엔지니어 관점/);
  assert.doesNotMatch(fetch.calls[0].body.messages[0].content, /\{FOCUS\}/);
});

test("generate reads the line format, even with quotes and markdown", async () => {
  const raw = 'Sure.\n**C**: cache\nQ: Why invalidate on "every" write?\nR: So readers never see stale prices.\nE: readers must never see stale prices\n\n- C: other\n- Q: Second?\n- R: r2\n- E: readers must never see stale prices';
  const { sphinx } = make([raw, '{"keep":[0,1]}']);
  const out = await sphinx.generate({ title: "t", text: LONG });
  assert.deepEqual(out.questions.map((x) => [x.concept, x.scenario]), [["cache", 'Why invalidate on "every" write?'], ["other", "Second?"]]);
});

test("generate retries once on unusable output", async () => {
  const gen = JSON.stringify({ questions: [q("a")] });
  const { sphinx, fetch } = make(["{not json", gen, '{"keep":[0]}']);
  const out = await sphinx.generate({ title: "t", text: LONG });
  assert.equal(out.questions.length, 1);
  // broken reply, one usable round, one more round to top up (empty), then review
  assert.equal(fetch.calls.length, 4);
});

test("generate still returns grounded drafts when the review keeps nothing", async () => {
  const { sphinx } = make([JSON.stringify({ questions: [q("a")] }), '{"keep":[]}']);
  const out = await sphinx.generate({ title: "t", text: LONG });
  assert.deepEqual(out.questions.map((x) => x.concept), ["a"]);
});

test("generate fails with no_questions when no evidence can be found in the document", async () => {
  const off = (c) => q(c, 0, "quantum computing changes cryptography forever");
  const { sphinx } = make([JSON.stringify({ questions: [off("a")] }), JSON.stringify({ questions: [off("b")] }), JSON.stringify({ questions: [off("c")] })]);
  await assert.rejects(sphinx.generate({ title: "t", text: LONG }), (e) => e instanceof SphinxError && e.code === "no_questions");
});

test("paraphrased evidence is replaced by the closest real sentence, and short rounds are topped up", async () => {
  const para = q("cache", 0, "readers must not ever see stale price values");
  const { sphinx, fetch } = make([JSON.stringify({ questions: [para] }), JSON.stringify({ questions: [q("ttl"), q("lock")] }), '{"keep":[0,1,2]}']);
  const out = await sphinx.generate({ title: "t", text: LONG, maxQuestions: 3 });
  assert.deepEqual(out.questions.map((x) => x.concept), ["cache", "ttl", "lock"]);
  assert.match(out.questions[0].evidence, /^The cache is invalidated on every write because readers must never see stale prices\.$/);
  assert.equal(fetch.calls.filter((c) => !c.body.messages[0].content.includes("검수자")).length, 2);
});

test("generate fails with bad_output after two broken replies", async () => {
  const { sphinx } = make(["nope", "still nope"]);
  await assert.rejects(sphinx.generate({ title: "t", text: LONG }), (e) => e.code === "bad_output");
});

test("HTTP errors and network errors map to codes", async () => {
  const { sphinx } = make([new Response("x", { status: 500 })]);
  await assert.rejects(sphinx.generate({ title: "t", text: LONG }), (e) => e.code === "llm_error");
  const s2 = createSphinx({ llm: { url: "http://x", model: "m" }, fetch: async () => { throw new TypeError("fail"); } });
  await assert.rejects(s2.generate({ title: "t", text: LONG }), (e) => e.code === "llm_unreachable");
});

test("grade returns verdict and feedback", async () => {
  const { sphinx, fetch } = make(['{"verdict":"fail","feedback":"Wrong cause."}\nassistant\n{"verdict":"pass"}']);
  const out = await sphinx.grade({ question: { id: "q1", ...q("cache") }, answer: "It gets faster", reason: "more memory" });
  assert.deepEqual(out, { verdict: "fail", feedback: "Wrong cause." });
  const sent = fetch.calls[0].body.messages[1].content;
  assert.match(sent, /r cache/);
  assert.match(sent, /It gets faster/);
  assert.match(sent, /more memory/);
});

test("grade rejects output without a verdict", async () => {
  const { sphinx } = make(['{"feedback":"?"}', '{"verdict":"maybe"}']);
  await assert.rejects(sphinx.grade({ question: { id: "q", ...q("a") }, answer: "x", reason: "y" }), (e) => e.code === "bad_output");
});

test("followUp returns a new question on the same concept", async () => {
  const { sphinx } = make([JSON.stringify({ scenario: "New case?", rubric: "nr", evidence: "ne" })]);
  const prev = { id: "q1", ...q("cache") };
  const out = await sphinx.followUp({ question: prev, previousAnswer: "x" });
  assert.equal(out.concept, "cache");
  assert.equal(out.scenario, "New case?");
  assert.notEqual(out.id, "q1");
});

test("sections mode asks one question per section, keeps document order, caps at 7 longest", async () => {
  const sec = (t, len) => ({ title: t, text: ("readers must never see stale prices. " + t + " ").repeat(len) });
  const sections = [sec("A", 3), sec("B", 9), sec("C", 4), sec("D", 8), sec("E", 5), sec("F", 7), sec("G", 6), sec("H", 10), sec("tiny", 0)];
  const raw = ["T: topic", ...[1, 2, 3].map((k) => `S: ${k}\nC: c${k}\nQ: q${k}?\nR: r${k}\nE: readers must never see stale prices`)].join("\n\n");
  const { sphinx, fetch } = make([raw, '{"keep":[2,0,1]}']);
  const out = await sphinx.generate({ title: "t", text: LONG, sections });
  const user = fetch.calls[0].body.messages[1].content;
  assert.match(user, /질문 7개/);
  assert.match(user, /\[절 1\] B/); // A (shortest) dropped, order kept
  assert.doesNotMatch(user, /\] A\n/);
  assert.doesNotMatch(user, /tiny/);
  assert.match(fetch.calls[0].body.messages[0].content, /절마다 질문을 정확히 하나씩/);
  assert.deepEqual(out.questions.map((x) => [x.concept, x.section]), [["c1", "B"], ["c2", "C"], ["c3", "D"]]);
});

test("fewer than 3 usable sections falls back to whole-document mode", async () => {
  const raw = "T: t\nS: 0\nC: a\nQ: q?\nR: r\nE: readers must never see stale prices";
  const { sphinx, fetch } = make([raw, '{"keep":[0]}']);
  await sphinx.generate({ title: "t", text: LONG, sections: [{ title: "x", text: LONG }], maxQuestions: 3 });
  assert.match(fetch.calls[0].body.messages[1].content, /질문 4개/);
  assert.match(fetch.calls[0].body.messages[0].content, /고르게 묻는다/);
});

test("sectionsFromHtml picks h2 sections and strips tags", async () => {
  const { sectionsFromHtml } = await import("../src/index.js");
  const html = "<h1>Doc</h1><p>intro</p><h2>Why</h2><p>Because &amp; reasons</p><h2>How</h2><ul><li>step</li></ul><h2>Limits</h2><p>some</p><script>x</script>";
  assert.deepEqual(sectionsFromHtml(html), [{ title: "Why", text: "Because & reasons" }, { title: "How", text: "step" }, { title: "Limits", text: "some" }]);
  assert.deepEqual(sectionsFromHtml("<h2>a</h2><p>x</p>"), []);
});

test("sectionsFromMarkdown ignores headings inside code fences", async () => {
  const { sectionsFromMarkdown } = await import("../src/index.js");
  const md = "# T\n## A\ntext a\n```\n## not a heading\n```\n## B\ntext b\n## C\ntext c\n";
  assert.deepEqual(sectionsFromMarkdown(md).map((s) => s.title), ["A", "B", "C"]);
});
