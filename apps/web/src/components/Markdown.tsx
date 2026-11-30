import type { ReactNode } from "react";

/**
 * Small, safe Markdown renderer for docs. It builds React elements directly (never raw HTML), so
 * pasted markup cannot run. Supports headings, paragraphs, bullet/numbered lists, quotes, code
 * blocks, **bold**, *italic*, `code` and http(s) links.
 */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${i++}`;
    if (m[2]) out.push(<strong key={k}>{m[2]}</strong>);
    else if (m[3]) out.push(<em key={k}>{m[3]}</em>);
    else if (m[4]) out.push(<code key={k} className="rounded bg-slate-100 px-1 py-0.5 text-[0.9em]">{m[4]}</code>);
    else out.push(<a key={k} href={m[6]} target="_blank" rel="noreferrer noopener" className="text-indigo-600 underline">{m[5]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export default function Markdown({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0, n = 0;
  const key = () => `b${n++}`;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.startsWith("```")) {
      const code: string[] = []; i++;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++;
      blocks.push(<pre key={key()} className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-sm text-slate-100"><code>{code.join("\n")}</code></pre>);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length, k = key();
      const cls = level === 1 ? "mt-6 text-2xl font-semibold" : level === 2 ? "mt-5 text-xl font-semibold" : "mt-4 text-lg font-semibold";
      blocks.push(level === 1 ? <h1 key={k} className={cls}>{inline(h[2], k)}</h1> : level === 2 ? <h2 key={k} className={cls}>{inline(h[2], k)}</h2> : <h3 key={k} className={cls}>{inline(h[2], k)}</h3>);
      i++; continue;
    }
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line), items: string[] = [];
      while (i < lines.length && (ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/).test(lines[i])) items.push(lines[i++].replace(/^\s*(?:[-*]|\d+\.)\s+/, ""));
      const k = key(), lis = items.map((t, j) => <li key={j}>{inline(t, `${k}-${j}`)}</li>);
      blocks.push(ordered ? <ol key={k} className="ml-6 list-decimal space-y-1">{lis}</ol> : <ul key={k} className="ml-6 list-disc space-y-1">{lis}</ul>);
      continue;
    }
    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) quote.push(lines[i++].replace(/^>\s?/, ""));
      const k = key();
      blocks.push(<blockquote key={k} className="border-l-4 border-slate-300 pl-3 text-slate-600">{inline(quote.join(" "), k)}</blockquote>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|>|\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])) para.push(lines[i++]);
    const k = key();
    blocks.push(<p key={k}>{inline(para.join(" "), k)}</p>);
  }
  return <div className="space-y-3 leading-relaxed">{blocks}</div>;
}
