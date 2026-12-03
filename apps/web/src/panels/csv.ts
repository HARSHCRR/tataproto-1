// Strict numeric CSV parsing for profiles. Data only: no formulas, no code execution, bounded size.
export function parseNumericCsv(text: string, cols = 2, maxRows = 100000): { rows: number[][]; error: string | null } {
  if (text.length > 10e6) return { rows: [], error: "file too large (limit 10 MB)" };
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const rows: number[][] = [];
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split(/[,;\t]/).map((x) => x.trim());
    if (parts.length < cols) return { rows: [], error: `line ${i + 1}: expected ${cols} columns` };
    const nums = parts.slice(0, cols).map((x) => (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(x) ? Number(x) : NaN));
    if (nums.some((n) => !Number.isFinite(n))) {
      if (i === 0 && rows.length === 0) continue; // header row
      return { rows: [], error: `line ${i + 1}: non-numeric value` };
    }
    rows.push(nums);
    if (rows.length > maxRows) return { rows: [], error: `more than ${maxRows} rows` };
  }
  if (rows.length < 2) return { rows: [], error: "need at least 2 data rows" };
  for (let i = 1; i < rows.length; i++) if (!(rows[i][0] > rows[i - 1][0])) return { rows: [], error: `time must increase strictly (row ${i + 1})` };
  return { rows, error: null };
}
