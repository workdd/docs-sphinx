# docs-sphinx

You can outsource the writing. You can't outsource the understanding.

docs-sphinx asks the author of a document a few **scenario questions** about it ("if X changed, what happens to this conclusion, and why?") and grades the answers with an LLM. It is a small, dependency-free engine. You plug it into whatever your team already uses to share documents: a wiki, an internal archive, a CI step.

Inspired by [Sphinx](https://github.com/parthh01/sphinx), which does the same for code at `git push`.

## How it works

1. **Generate**: one question per section of the table of contents, each tied to the document's main topic (no side details). Questions ask about things the document states: why a method was chosen, what a step is for, what a metric means, what problem a design prevents. No detail questions (counts, values, column names) and no hypotheticals the document doesn't cover. Output is a line format (`C:`, `Q:`, `R:`, `E:`) because quotes copied from documents break JSON from small models.
2. **Ground**: each question carries a verbatim evidence sentence. Questions whose evidence is not actually in the document are dropped in code.
3. **Review**: a second call drops detail, listing and duplicate questions and puts "why" questions first.
4. **Grade**: the author's answer and reason are checked against the rubric and the quoted evidence.
5. **Follow up** (optional): on a wrong answer, ask the same concept again in a new scenario.

Grading calls are independent, so grade all answers at once with `Promise.all`. With a 14B model on one GPU, five parallel grades took about 9 seconds in our test.

The check is open-book on purpose. A scenario question is hard to answer by searching the text if you don't understand it.

## Install

```bash
npm install github:workdd/docs-sphinx#v0.4.0
```

Requires Node 22+ or any runtime with `fetch` and `AbortSignal.timeout` (Cloudflare Workers works).

## Usage

```js
import { createSphinx, SphinxError } from "docs-sphinx";

const sphinx = createSphinx({
  llm: {
    url: "http://localhost:8000",      // any OpenAI-compatible server (vLLM, Ollama, ...)
    model: "my-model",
    extraBody: {},                     // model-specific fields merged into each request
    headers: {},                       // e.g. { authorization: "Bearer ..." }
    timeoutMs: 180000,
  },
  focus: "Ask what an ML engineer should know: why this method, what each step is for, what the metrics mean", // optional
});

// one question per section when the document has 3+ headings (max 7), otherwise up to maxQuestions
import { sectionsFromHtml, sectionsFromMarkdown } from "docs-sphinx";
const sections = sectionsFromHtml(html); // or sectionsFromMarkdown(md)
const { questions, skipped } = await sphinx.generate({ title, text, sections, maxQuestions: 3 });
// questions: [{ id, concept, scenario, rubric, evidence }]
// skipped: null | "too_short"

const { verdict, feedback } = await sphinx.grade({ question: questions[0], answer, reason });
// verdict: "pass" | "fail"

const next = await sphinx.followUp({ question: questions[0], previousAnswer: answer });
```

Keep `rubric` and `evidence` on your server. Show the author only `scenario` and `feedback`.

Errors are `SphinxError` with `code`: `llm_unreachable`, `llm_error`, `bad_output` (the model broke JSON twice), `no_questions` (nothing survived review).

`PROMPT_VER` changes whenever prompts change, so you can tell stored results apart.

## Prompts and language

Prompts are Korean for now (`locale: "ko"`). Questions come out in the document's language in practice. PRs for other locales are welcome: add an entry to `src/prompts.js`.

## Limits

- The grader is an LLM and can be wrong. Give authors a way to dispute a question.
- Passing does not prove the author understood the document unaided.
- Small models (tested with a 14B model) sometimes put facts outside the document into a rubric. The review pass catches most of them, not all.

## Test

```bash
npm test
```

## License

MIT
