import { escapeHtml } from "./markdown";

/**
 * Horizontal stacked bar charts as plain SVG, for the Findings page and the
 * report. In the report a chart is a fenced block the team can edit:
 *
 *   ```chart
 *   title: Evidence by claim
 *   series: For, Against, Neutral
 *   H1 Clients are loyal | 2, 0, 1
 *   ```
 *
 * Every label is escaped and every value is a number, so the SVG is safe to inject.
 */
export interface BarChart {
  title: string;
  series: string[];
  rows: Array<{ label: string; values: number[] }>;
}

// Series named for a status get its colour (the app's success / destructive / warning);
// anything else takes the next neutral-safe hue in fixed order.
const STATUS: Array<[RegExp, string]> = [
  [/^(for|support|supported)/i, "#067647"],
  [/^(against|contradict|contradicted)/i, "#d92d20"],
  [/^mixed/i, "#b54708"],
  [/^(neutral|thin|insufficient|open|not tested)/i, "#98a2b3"],
];
const OTHER = ["#5e6ad2", "#0e9384", "#b54708", "#98a2b3"];
export const seriesColor = (name: string, i: number) =>
  STATUS.find(([re]) => re.test(name.trim()))?.[1] ?? OTHER[i % OTHER.length]!;

/** The Markdown block for a chart (what parseChart reads back). */
export const chartBlock = (c: BarChart) =>
  [
    "```chart",
    `title: ${c.title}`,
    `series: ${c.series.join(", ")}`,
    ...c.rows.map((r) => `${r.label.replace(/\|/g, "/")} | ${r.values.join(", ")}`),
    "```",
  ].join("\n");

export function parseChart(src: string): BarChart | null {
  let title = "";
  let series: string[] = [];
  const rows: BarChart["rows"] = [];
  for (const line of src
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const head = line.match(/^(title|series):\s*(.*)$/i);
    if (head?.[1]!.toLowerCase() === "title") title = head[2]!;
    else if (head)
      series = head[2]!
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    else {
      const at = line.lastIndexOf("|");
      if (at < 0) continue;
      const values = line
        .slice(at + 1)
        .split(",")
        .map((v) => Math.max(0, Number(v.trim()) || 0));
      rows.push({ label: line.slice(0, at).trim(), values });
    }
  }
  return series.length && rows.length ? { title, series, rows } : null;
}

const W = 640;
const LABEL_W = 210;
const BAR_W = W - LABEL_W - 44;
const ROW_H = 30;
const BAR_H = 14;
const TOP = 58;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function chartSvg(c: BarChart): string {
  const max = Math.max(1, ...c.rows.map((r) => r.values.reduce((a, b) => a + b, 0)));
  const h = TOP + c.rows.length * ROW_H + 8;
  const t = (x: number, y: number, s: string, attrs = "") =>
    `<text x="${x}" y="${y}" ${attrs}>${escapeHtml(s)}</text>`;
  // Legend: always present (identity is never colour alone).
  let lx = 0;
  const legend = c.series
    .map((s, i) => {
      const x = lx;
      lx += 22 + s.length * 7 + 14;
      return `<rect x="${x}" y="30" width="10" height="10" rx="2" fill="${seriesColor(s, i)}"/>${t(x + 16, 39, s, 'fill="#667085"')}`;
    })
    .join("");
  const rows = c.rows
    .map((r, k) => {
      const y = TOP + k * ROW_H;
      const total = r.values.reduce((a, b) => a + b, 0);
      let x = LABEL_W;
      const segs = r.values
        .map((v, i) => {
          if (!v) return "";
          const w = (v / max) * BAR_W;
          const seg = `<rect x="${x.toFixed(1)}" y="${y + (ROW_H - BAR_H) / 2}" width="${Math.max(1, w - 2).toFixed(1)}" height="${BAR_H}" rx="3" fill="${seriesColor(c.series[i] ?? "", i)}"><title>${escapeHtml(`${r.label} — ${c.series[i] ?? ""}: ${v}`)}</title></rect>`;
          x += w;
          return seg;
        })
        .join("");
      return (
        `<g>${t(0, y + ROW_H / 2 + 4, clip(r.label, 30), 'fill="#1f2937"')}<title>${escapeHtml(r.label)}</title></g>` +
        `<line x1="${LABEL_W}" x2="${LABEL_W}" y1="${y + 4}" y2="${y + ROW_H - 4}" stroke="#e5e7eb"/>` +
        segs +
        t(x + 6, y + ROW_H / 2 + 4, String(total), 'fill="#667085"')
      );
    })
    .join("");
  return (
    `<svg viewBox="0 0 ${W} ${h}" width="100%" role="img" aria-label="${escapeHtml(c.title || "Chart")}" ` +
    `style="max-width:${W}px;font:12px Inter,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif" xmlns="http://www.w3.org/2000/svg">` +
    (c.title ? t(0, 14, c.title, 'fill="#111827" font-weight="600" font-size="13"') : "") +
    legend +
    rows +
    `</svg>`
  );
}
