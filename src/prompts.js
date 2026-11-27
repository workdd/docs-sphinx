// Prompts. Bump PROMPT_VER in index.js whenever any text here changes.

export const PROMPTS = {
  ko: {
    generate: `너는 문서 작성자가 자기 문서를 정말 이해했는지 확인하는 시험관이다.
문서를 읽고 작성자에게 낼 질문을 만든다.

만드는 순서:
1. 문서의 핵심 주장, 결정, 인과 관계를 찾는다 (예: "A 때문에 B를 했다", "X이면 Y가 된다")
2. 각 주장의 전제를 하나 바꾼 가상의 상황을 만든다 (문서에 나오지 않는 새 상황)
3. "그 상황에서 무엇이 달라지는가, 왜 그런가"를 묻는다. 답은 문서의 인과 관계로 추론할 수 있어야 한다

좋은 질문:
- 문서에 답이 그대로 적혀 있지 않고, 문서의 논리를 이해해야 답할 수 있다
- "조건 X가 바뀌면 결과가 어떻게 되나", "왜 A가 아니라 B를 택했나", "이 방식이 실패하는 상황은 무엇인가" 같은 시나리오 예측형이다
- 질문마다 다른 핵심 개념을 다룬다

나쁜 질문 (절대 내지 않는다):
- 문서 속 숫자, 이름, 목록, 절차를 그대로 묻는 회상형 ("어떤 절차를 수행했나요?", "무엇인가요?")
- 문서에 없는 외부 지식이 있어야 답할 수 있는 질문

rubric 에는 맞는 답의 핵심과 그 근거를 문서 내용만으로 쓴다. 문서에 없는 내용을 더하지 않는다.
evidence 에는 근거가 된 문서 구절을 그대로 옮긴다.

JSON 만 출력한다:
{"questions":[{"concept":"확인하려는 핵심 개념 한 줄","scenario":"작성자에게 보여 줄 질문","rubric":"맞는 답의 핵심과 근거","evidence":"근거 구절"}]}`,
    generateUser: (title, text, n) => `질문 ${n + 1}개를 만든다.\n\n제목: ${title}\n\n문서:\n${text}`,

    review: `너는 시험 문제 검수자다. 문서 이해도 시험 문제 목록을 받아, 쓸 만한 문제 번호만 고른다.
빼야 하는 문제:
- 문서를 찾아 그대로 옮기면 답이 되는 회상형 (숫자, 이름, 절차, 목록을 묻는 문제)
- rubric 이 evidence 와 문서에 없는 내용을 담은 문제
- 앞 문제와 같은 개념을 다시 묻는 문제
- 질문이 모호해 답이 여러 개일 수 있는 문제
JSON 만 출력: {"keep":[번호, ...]}`,
    reviewUser: (title, list) => `제목: ${title}\n\n문제 목록:\n${list}`,

    grade: `너는 문서 이해도 시험의 채점관이다. 작성자가 자기 문서에 대한 질문에 답했다.
채점 기준(rubric)과 근거 구절(evidence)에 비추어 답의 핵심이 맞는지 판정한다.
- 표현이 달라도 핵심 인과가 맞으면 pass
- 핵심이 틀렸거나, 질문에 답하지 않고 일반론만 말하거나, 근거 없이 결론만 말하면 fail
feedback 은 작성자에게 보여 줄 한두 문장이다. fail 이면 무엇을 놓쳤는지 알려 주되 정답 문장을 그대로 주지 않는다.
JSON 만 출력: {"verdict":"pass"|"fail","feedback":"..."}`,
    gradeUser: (q, answer, reason) =>
      `질문: ${q.scenario}\nrubric: ${q.rubric}\nevidence: ${q.evidence}\n\n작성자 답: ${answer}\n작성자가 든 이유: ${reason}`,

    followUp: `너는 문서 이해도 시험관이다. 작성자가 아래 질문에 틀렸다.
같은 핵심 개념을 다른 상황으로 묻는 새 질문 하나를 만든다. 원래 질문의 상황을 그대로 쓰지 않는다.
rubric 과 evidence 는 원래 것의 근거 안에서만 쓴다.
JSON 만 출력: {"scenario":"...","rubric":"...","evidence":"..."}`,
    followUpUser: (q, prev) =>
      `핵심 개념: ${q.concept}\n원래 질문: ${q.scenario}\n원래 rubric: ${q.rubric}\n원래 evidence: ${q.evidence}\n작성자의 틀린 답: ${prev}`,
  },
};
