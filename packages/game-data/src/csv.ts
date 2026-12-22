/** Reads one CSV export (RFC 4180: quoted fields, doubled quotes, newlines in quotes) into rows keyed by column. */
export function parseCsv(text: string): Record<string, string>[] {
  const lines: string[][] = [];
  let line: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endLine = () => {
    line.push(field);
    if (line.length > 1 || line[0] !== "") lines.push(line);
    line = [];
    field = "";
  };
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      line.push(field);
      field = "";
    } else if (c === "\n") endLine();
    else if (c !== "\r") field += c;
  }
  if (quoted) throw new Error("CSV ends inside a quoted field");
  endLine();
  const [header, ...rows] = lines;
  if (!header) return [];
  return rows.map((row, n) => {
    if (row.length !== header.length) throw new Error(`CSV row ${n + 2} has ${row.length} fields, the header has ${header.length}`);
    return Object.fromEntries(header.map((name, c) => [name, row[c]!]));
  });
}
