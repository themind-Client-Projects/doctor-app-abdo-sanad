/** One table in the exported file. */
export type CsvSection = { title: string; head: string[]; rows: (string | number)[][] };

/**
 * A cell Excel reads as text or a number, never as a formula: a partner named
 * «=HYPERLINK(…)» would otherwise run when the owner opens the report.
 */
function cell(value: string | number): string {
  const raw = String(value);
  const text = typeof value === "string" && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The BOM is what makes Excel read the Arabic as UTF-8. */
export function toCsv(sections: CsvSection[]): string {
  const lines = sections.flatMap((s) => [
    cell(s.title),
    s.head.map(cell).join(","),
    ...s.rows.map((r) => r.map(cell).join(",")),
    "",
  ]);
  return `\uFEFF${lines.join("\r\n")}`;
}
