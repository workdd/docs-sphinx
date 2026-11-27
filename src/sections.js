// Split a document into sections by its headings, so questions can follow the table of contents.
// Picks the heading level that gives a usable number of sections (h2 first, then h1, then h3).

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const decode = (s) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, k) => ENT[k]).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d));
const clean = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function bySplit(parts) {
  // parts: [{ title, text }] in order, title "" for text before the first heading
  return parts.filter((p) => p.title && p.text);
}

export function sectionsFromHtml(html) {
  const body = String(html ?? "")
    .replace(/<(script|style|noscript|template|nav)\b[\s\S]*?<\/\1>/gi, " ");
  for (const level of [2, 1, 3]) {
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, "gi");
    const marks = [...body.matchAll(re)];
    if (marks.length < 3) continue;
    const parts = marks.map((m, i) => {
      const end = i + 1 < marks.length ? marks[i + 1].index : body.length;
      return { title: clean(m[1]).slice(0, 120), text: clean(body.slice(m.index + m[0].length, end)) };
    });
    const out = bySplit(parts);
    if (out.length >= 3) return out;
  }
  return [];
}

export function sectionsFromMarkdown(md) {
  const lines = String(md ?? "").split(/\r?\n/);
  for (const level of [2, 1, 3]) {
    const head = new RegExp(`^#{${level}}\\s+(.+?)\\s*#*\\s*$`);
    const parts = [];
    let cur = null;
    let fence = false;
    for (const line of lines) {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      const m = !fence && line.match(head);
      if (m) { cur = { title: m[1].trim().slice(0, 120), text: "" }; parts.push(cur); continue; }
      if (cur) cur.text += line + "\n";
    }
    const out = bySplit(parts.map((p) => ({ title: p.title, text: p.text.replace(/\s+/g, " ").trim() })));
    if (out.length >= 3) return out;
  }
  return [];
}
