import type { FileScore, Report, TrendPoint } from "./model.js";

export interface TextOptions {
  color: boolean;
  plain: boolean;
  details: boolean;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (n: number) => n.toLocaleString("en-US");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const readingTime = (minutes: number) => (minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`);

/** A reading list, not an accusation: files and reasons, never who approved what. */
export function renderText(r: Report, opts: TextOptions): string {
  const paint = (code: string, s: string) => (opts.color ? `${code}${s}\x1b[0m` : s);
  const bold = (s: string) => paint("\x1b[1m", s);
  const dim = (s: string) => paint("\x1b[2m", s);
  const t = r.totals;
  const lines = [bold(`neverread: ${r.repo ?? "this repository"}, ${num(t.lines)} lines, ${r.prs.length} pull request${r.prs.length === 1 ? "" : "s"} analyzed`), ""];
  const row = (label: string, value: string, note = "") => lines.push(`  ${label.padEnd(24)}${value.padStart(5)}   ${note}`);
  row("Never read by a human", bold(pct(r.share.unread)), `(${num(t.unreadLines)} lines)${r.partial ? dim(" at least, see Partial below") : ""}`);
  row("Agent-written", pct(r.share.agent), `(${num(t.agentLines)} lines)`);
  row("Agent-written + read", pct(r.share.agentRead), t.ackedLines ? `(${num(t.ackedLines)} lines read with neverread ack)` : "");
  if (t.unknownLines > 0) row("Agent-written, unknown", pct(r.share.unknown), dim("(review not checked)"));

  const risky = r.files.filter((f) => f.unreadLines > 0).slice(0, opts.details ? 50 : 3);
  if (risky.length > 0) {
    lines.push("", bold("  Highest-risk unread code"));
    const w = Math.min(48, Math.max(...risky.map((f) => f.path.length)));
    for (const f of risky) lines.push(`    ${f.path.padEnd(w)}   ${`${num(f.unreadLines)} lines`.padStart(11)}   ${f.reason ?? ""}${f.sensitive ? dim(` (${f.sensitive})`) : ""}`);
  } else if (t.agentLines > 0 && !r.partial) {
    lines.push("", "  Every agent-written line was read by a person.");
  } else if (t.agentLines === 0) {
    lines.push("", "  No agent-written lines found (from commit trailers and agent accounts).");
  }

  if (opts.details) {
    if (r.prs.length > 0) {
      lines.push("", bold("  Pull requests"));
      for (const p of r.prs) lines.push(`    #${String(p.number).padEnd(6)} ${p.status.padEnd(7)} ${p.rule}${p.botReviewers.length ? dim(`  bots: ${p.botReviewers.join(", ")}`) : ""}`, dim(`            ${p.url}`));
    }
    if (r.directPushes.length > 0) {
      lines.push("", bold("  Direct pushes with agent-written lines"));
      for (const d of r.directPushes.slice(0, 30)) lines.push(`    ${d.sha.slice(0, 7)}  ${String(d.agentLines).padStart(6)} lines   ${d.subject}`);
    }
  }

  if (r.queue.length > 0) {
    const total = r.queue.reduce((s, q) => s + q.minutes, 0);
    lines.push("", `  ${"Read queue:".padEnd(12)}${r.queue.length} file${r.queue.length === 1 ? "" : "s"}, about ${readingTime(total)}`.padEnd(46) + dim("neverread queue"));
  }
  lines.push(`  ${"Treemap:".padEnd(12)}neverread --html`.padEnd(46) + dim("writes neverread-report.html"));
  for (const n of r.notes) lines.push(dim(`  ${n}`));
  return lines.join("\n");
}

export function renderQueue(r: Report): string {
  if (r.queue.length === 0) return "Nothing to read: no unread agent-written code.";
  const total = r.queue.reduce((s, q) => s + q.minutes, 0);
  const lines = [`Read queue: ${r.queue.length} file${r.queue.length === 1 ? "" : "s"}, about ${readingTime(total)}`, ""];
  const w = Math.min(50, Math.max(...r.queue.map((q) => q.path.length)));
  r.queue.forEach((q, i) => lines.push(`  ${String(i + 1).padStart(2)}. ${q.path.padEnd(w)}  ${readingTime(q.minutes).padStart(6)}  ${q.unreadLines} lines, ${q.reason}${q.sensitive ? ` (${q.sensitive})` : ""}`));
  lines.push("", "After reading a file: neverread ack <file>, then commit .neverread/reads.json.");
  return lines.join("\n");
}

export function renderTrend(points: TrendPoint[], plain: boolean, partial: boolean): string {
  if (points.length === 0) return "No history in the last 12 weeks.";
  const max = Math.max(0.01, ...points.map((p) => p.share));
  const lines = [`Unread over the last ${points.length} week${points.length === 1 ? "" : "s"}${partial ? " (partial: review evidence not checked)" : ""}`, ""];
  for (const p of points) {
    const w = Math.round((p.share / max) * 30);
    lines.push(`  ${p.week}  ${pct(p.share).padStart(4)}  ${(plain ? "#" : "█").repeat(w)}  ${p.commit.slice(0, 7)}`);
  }
  return lines.join("\n");
}

/** shields.io endpoint badge: the share of lines that are human-written or were read. */
export function badge(r: Report): { schemaVersion: 1; label: string; message: string; color: string } {
  const coverage = 1 - r.share.unread;
  const color = coverage >= 0.9 ? "brightgreen" : coverage >= 0.75 ? "yellow" : coverage >= 0.5 ? "orange" : "red";
  return { schemaVersion: 1, label: "read coverage", message: pct(coverage), color };
}

/** 1200×630 card. The repository name appears only with showRepo (A7). */
export function card(r: Report, showRepo: boolean): string {
  const name = showRepo && r.repo ? r.repo : "this repo";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${pct(r.share.unread)} of ${esc(name)} has never been read by a human">
  <rect width="1200" height="630" fill="#101418"/>
  <text x="100" y="300" fill="#ff7b72" font-family="ui-sans-serif,system-ui,sans-serif" font-size="220" font-weight="800">${pct(r.share.unread)}</text>
  <text x="100" y="390" fill="#e6edf3" font-family="ui-sans-serif,system-ui,sans-serif" font-size="52" font-weight="600">of ${esc(name)} has never been</text>
  <text x="100" y="456" fill="#e6edf3" font-family="ui-sans-serif,system-ui,sans-serif" font-size="52" font-weight="600">read by a human</text>
  <text x="100" y="540" fill="#8b949e" font-family="ui-sans-serif,system-ui,sans-serif" font-size="30">${pct(r.share.agent)} agent-written${r.partial ? ", review evidence partial" : ""}</text>
  <text x="1100" y="590" text-anchor="end" fill="#484f58" font-family="ui-monospace,monospace" font-size="24">neverread</text>
</svg>
`;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Squarified treemap layout (Bruls et al.): rectangles close to square, sized by lines. */
function squarify<T extends { size: number }>(items: T[], box: Box): (T & Box)[] {
  const out: (T & Box)[] = [];
  const total = items.reduce((s, i) => s + i.size, 0);
  if (total <= 0) return out;
  const scale = (box.w * box.h) / total;
  const queue = [...items].sort((a, b) => b.size - a.size).map((i) => ({ item: i, area: i.size * scale }));
  let { x, y, w, h } = box;
  while (queue.length > 0) {
    const short = Math.min(w, h);
    const row: typeof queue = [];
    const worst = (r: typeof queue) => {
      const sum = r.reduce((s, a) => s + a.area, 0);
      const max = Math.max(...r.map((a) => a.area));
      const min = Math.min(...r.map((a) => a.area));
      return Math.max((short * short * max) / (sum * sum), (sum * sum) / (short * short * min));
    };
    while (queue.length > 0 && (row.length === 0 || worst([...row, queue[0] as (typeof queue)[number]]) <= worst(row))) row.push(queue.shift() as (typeof queue)[number]);
    const sum = row.reduce((s, a) => s + a.area, 0);
    const thick = sum / short;
    let offset = 0;
    for (const a of row) {
      const len = a.area / thick;
      out.push(w >= h ? { ...a.item, x, y: y + offset, w: thick, h: len } : { ...a.item, x: x + offset, y, w: len, h: thick });
      offset += len;
    }
    if (w >= h) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
  }
  return out;
}

/**
 * Treemap fills. Read is blue and unread is one orange hue stepping from dim to bright, so the categories differ by
 * hue on the blue-orange axis and by lightness: checked with OKLab ΔE ≥ 14 between every pair under simulated
 * protanopia and deuteranopia, and ≥ 3:1 against the #0d1117 background.
 */
export const TREEMAP = { human: "#30363d", read: "#58a6ff", low: "#a55a22", mid: "#e8893a", high: "#ffc58a" } as const;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Single-file HTML report: treemap of folders and files colored by unread share, plus a sortable table. No network requests (A6). */
export function html(r: Report): string {
  const groups = new Map<string, FileScore[]>();
  for (const f of r.files) {
    const top = f.path.includes("/") ? (f.path.split("/")[0] as string) : ".";
    groups.set(top, [...(groups.get(top) ?? []), f]);
  }
  const W = 1000;
  const H = 560;
  const folders = squarify([...groups].map(([name, files]) => ({ name, files, size: files.reduce((s, f) => s + f.lines, 0) })), { x: 0, y: 0, w: W, h: H });
  const color = (f: FileScore) => {
    const share = f.lines === 0 ? 0 : f.unreadLines / f.lines;
    if (f.unknownLines > 0 && f.unreadLines === 0) return "url(#unknown)";
    return share === 0 ? (f.agentLines > 0 ? TREEMAP.read : TREEMAP.human) : share < 0.25 ? TREEMAP.low : share < 0.6 ? TREEMAP.mid : TREEMAP.high;
  };
  // Label ink per cell: whichever of near-black or white reads better on the fill.
  const ink = (fill: string) => (fill.startsWith("#") && luminance(fill) > 0.18 ? "#0d1117" : "#f0f6fc");
  const cells: string[] = [];
  for (const g of folders) {
    const pad = 2;
    const inner = squarify(g.files.map((f) => ({ ...f, size: f.lines })), { x: g.x + pad, y: g.y + 18, w: Math.max(0, g.w - pad * 2), h: Math.max(0, g.h - 18 - pad) });
    cells.push(`<g><rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" fill="#0d1117" stroke="#484f58"/><text x="${g.x + 4}" y="${g.y + 13}" class="label">${esc(g.name)}</text></g>`);
    for (const f of inner) {
      if (f.w < 1 || f.h < 1) continue;
      const label = `${f.path}: ${f.unreadLines} of ${f.lines} lines unread${f.reason ? `, ${f.reason}` : ""}`;
      cells.push(`<a href="#f-${esc(slug(f.path))}" tabindex="0" aria-label="${esc(label)}"><title>${esc(label)}</title><rect x="${f.x.toFixed(1)}" y="${f.y.toFixed(1)}" width="${f.w.toFixed(1)}" height="${f.h.toFixed(1)}" fill="${color(f)}" stroke="#0d1117"/>${f.w > 60 && f.h > 14 ? `<text x="${(f.x + 3).toFixed(1)}" y="${(f.y + 12).toFixed(1)}" class="cell" fill="${ink(color(f))}">${esc(f.path.split("/").at(-1) ?? "")}</text>` : ""}</a>`);
    }
  }
  const rows = r.files
    .map((f) => `<tr id="f-${esc(slug(f.path))}"><td><code>${esc(f.path)}</code></td><td>${f.lines}</td><td>${f.agentLines}</td><td>${f.unreadLines}</td><td>${f.unknownLines}</td><td>${f.readLines}</td><td>${f.risk}</td><td>${esc(f.reason ?? "")}${f.sensitive ? ` <span class="tag">${esc(f.sensitive)}</span>` : ""}</td></tr>`)
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>neverread report</title>
<style>
:root{color-scheme:light dark;--fg:#1b1f24;--bg:#fff;--line:#d8dee4;--muted:#59636e}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--bg:#0d1117;--line:#30363d;--muted:#9da7b3}}
body{font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg);max-width:1100px;margin:0 auto;padding:24px}
svg{width:100%;height:auto;display:block;border-radius:6px}.label{fill:#c9d1d9;font:12px ui-monospace,monospace}.cell{font:11px ui-monospace,monospace;pointer-events:none}
a:focus rect{stroke:#fff;stroke-width:3}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid var(--line)}
th button{font:inherit;font-weight:600;background:none;border:0;color:inherit;cursor:pointer;padding:0}code{font-family:ui-monospace,monospace;font-size:13px}
.muted{color:var(--muted)}.tag{font-size:12px;border:1px solid var(--line);border-radius:4px;padding:0 4px}.key span{display:inline-block;width:12px;height:12px;border-radius:2px;margin:0 4px 0 12px;vertical-align:middle}
:focus-visible{outline:3px solid #58a6ff;outline-offset:2px}tr:target{background:rgba(88,166,255,.15)}
</style></head><body>
<h1>${pct(r.share.unread)} never read by a human</h1>
<p>${r.repo ? `${esc(r.repo)}, ` : ""}${num(r.totals.lines)} lines at <code>${r.head.slice(0, 7)}</code>: ${pct(r.share.agent)} agent-written, ${pct(r.share.agentRead)} agent-written and read${r.totals.unknownLines ? `, ${pct(r.share.unknown)} unknown` : ""}.${r.partial ? " <strong>Partial:</strong> review evidence wasn't checked for every pull request." : ""}</p>
<p class="key muted">Each box is a file, sized by lines and grouped by top folder. Color is the unread share, blue for read and a darker-to-brighter orange as more is unread (safe for color-blind readers):<span style="background:${TREEMAP.human}"></span>no agent code<span style="background:${TREEMAP.read}"></span>read<span style="background:${TREEMAP.low}"></span>under 25%<span style="background:${TREEMAP.mid}"></span>under 60%<span style="background:${TREEMAP.high}"></span>60% or more<span style="background:repeating-linear-gradient(45deg,#6e7681 0 3px,#30363d 3px 6px)"></span>unknown. Select a box to jump to its row.</p>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Treemap of files by unread share; the table below has the same data"><defs><pattern id="unknown" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#30363d"/><rect width="4" height="8" fill="#6e7681"/></pattern></defs>${cells.join("")}</svg>
<h2>Files</h2>
<table id="files"><thead><tr><th scope="col"><button type="button" data-k="0">File</button></th><th scope="col"><button type="button" data-k="1">Lines</button></th><th scope="col"><button type="button" data-k="2">Agent</button></th><th scope="col"><button type="button" data-k="3">Unread</button></th><th scope="col"><button type="button" data-k="4">Unknown</button></th><th scope="col"><button type="button" data-k="5">Read</button></th><th scope="col"><button type="button" data-k="6">Risk</button></th><th scope="col">Why unread</th></tr></thead>
<tbody>
${rows}
</tbody></table>
<p class="muted">neverread ${esc(r.version)}. Read = a person left a review comment, requested changes, approved after enough time to read, or added commits by hand; or the file was acked with neverread ack.</p>
<script>
for (const b of document.querySelectorAll("th button")) b.addEventListener("click", () => {
  const k = Number(b.dataset.k), body = document.querySelector("#files tbody"), rows = [...body.rows];
  const asc = b.dataset.dir !== "asc"; b.dataset.dir = asc ? "asc" : "desc";
  rows.sort((x, y) => { const a = x.cells[k].textContent, c = y.cells[k].textContent; const d = k === 0 ? a.localeCompare(c) : Number(a) - Number(c); return asc ? d : -d; });
  body.append(...rows);
});
</script>
</body></html>
`;
}

const slug = (p: string) => p.replace(/[^\w.-]+/g, "-");
