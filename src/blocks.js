// Line-based question format. More robust than JSON for small models: quotes copied
// from the document cannot break it.
//   S: section number (optional)
//   C: concept
//   Q: question
//   R: rubric
//   E: evidence
const KEYS = { s: "section", c: "concept", q: "scenario", r: "rubric", e: "evidence" };

export function parseQuestionBlocks(text) {
  const out = [];
  let cur = {};
  const flush = () => { if (cur.scenario) out.push(cur); cur = {}; };
  const s = String(text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
  for (const line of s.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:[-*]\s*)?(?:\*\*)?([SCQREscqre])(?:\*\*)?\s*[:：]\s*(.*)$/);
    if (!m) continue;
    const key = KEYS[m[1].toLowerCase()];
    // a new C or Q after a complete question starts the next block
    if (((key === "section" || key === "concept") && cur.scenario) || (key === "scenario" && cur.scenario)) flush();
    cur[key] = m[2].trim();
  }
  flush();
  return out;
}
