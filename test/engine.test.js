import { test } from "node:test";
import assert from "node:assert/strict";
import { createSphinx, extractJson, SphinxError, PROMPT_VER } from "../src/index.js";

const LONG = "The cache is invalidated on every write because readers must never see stale prices. ".repeat(10);

// Fake OpenAI-compatible endpoint that answers from a queue of message contents.
function fakeFetch(replies) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const next = replies.shift();
    if (next === undefined) throw new Error("unexpected LLM call");
    if (next instanceof Response) return next;
    return Response.json({ choices: [{ message: { content: next } }] });
  };
  fn.calls = calls;
  return fn;
}

const q = (concept, i = 0, evidence = "readers must never see stale prices") => ({ concept, scenario: `Why ${concept}? (${i})`, rubric: `r ${concept}`, evidence });
const make = (replies, opts = {}) => {
  const fetch = fakeFetch(replies);
  const sphinx = createSphinx({ llm: { url: "http://localhost:8000/", model: "my-model", ...opts }, fetch });
  return { sphinx, fetch };
};

test("PROMPT_VER is exported", () => {
  assert.equal(PROMPT_VER, 5);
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
  assert.equal(fetch.calls.length, 2);
  assert.equal(fetch.calls[0].url, "http://localhost:8000/v1/chat/completions");
  assert.equal(fetch.calls[0].body.model, "my-model");
  assert.deepEqual(fetch.calls[0].body.stop, ["<|stop|>"]);
  assert.match(fetch.calls[0].body.messages[1].content, /Cache design/);
  // the review call sees the numbered questions
  assert.match(fetch.calls[1].body.messages[1].content, /\[0\]/);
});

test("generate keeps only what the review pass keeps", async () => {
  const gen = JSON.stringify({ questions: [q("a"), q("b"), q("c")] });
  const { sphinx } = make([gen, '{"keep":[2]}']);
  const out = await sphinx.generate({ title: "t", text: LONG });
  assert.deepEqual(out.questions.map((x) => x.concept), ["c"]);
});

test("generate follows the review order and drops questions whose evidence is not in the text", async () => {
  const gen = JSON.stringify({ questions: [q("a"), q("made-up", 1, "the system uses a graph database for speed"), q("b"), q("spaced", 3, "Readers  must never,see stale  prices!")] });
  const { sphinx, fetch } = make([gen, '{"keep":[2,0,1]}']);
  const out = await sphinx.generate({ title: "t", text: LONG });
  // the review only sees grounded drafts: a, b, spaced -> indices 0,1,2; keep [2,0,1] puts spaced first
  assert.deepEqual(out.questions.map((x) => x.concept), ["spaced", "a", "b"]);
  assert.doesNotMatch(fetch.calls[1].body.messages[1].content, /made-up/);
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
  assert.match(fetch.calls[1].body.messages[0].content, /관점: ML 엔지니어 관점/);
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
  assert.equal(fetch.calls.length, 3);
});

test("generate fails with no_questions when the review keeps nothing", async () => {
  const { sphinx } = make([JSON.stringify({ questions: [q("a")] }), '{"keep":[]}']);
  await assert.rejects(sphinx.generate({ title: "t", text: LONG }), (e) => e instanceof SphinxError && e.code === "no_questions");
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
