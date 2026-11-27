# docs-sphinx

You can outsource the writing. You can't outsource the understanding.

docs-sphinx asks the author of a document a few **scenario questions** about it ("if X changed, what happens to this conclusion, and why?") and grades the answers with an LLM. It is a small, dependency-free engine. You plug it into whatever your team already uses to share documents: a wiki, an internal archive, a CI step.

Inspired by [Sphinx](https://github.com/parthh01/sphinx), which does the same for code at `git push`.

## How it works

1. **Generate**: the model finds the document's main claims and causal links, changes one premise, and asks what follows. Recall questions ("what was the value in section 3?") are not allowed.
2. **Review**: a second call drops recall questions, questions whose rubric goes beyond the document, and duplicate concepts.
3. **Grade**: the author's answer and reason are checked against the rubric and the quoted evidence.
4. **Follow up** (optional): on a wrong answer, ask the same concept again in a new scenario.

Grading calls are independent, so grade all answers at once with `Promise.all`. With a 14B model on one GPU, five parallel grades took about 9 seconds in our test.

The check is open-book on purpose. A scenario question is hard to answer by searching the text if you don't understand it.

## Install

```bash
npm install github:workdd/docs-sphinx#v0.2.0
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
});

const { questions, skipped } = await sphinx.generate({ title, text, maxQuestions: 3 });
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
