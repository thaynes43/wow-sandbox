import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type pg from "pg";

// Reference data: tables whose whole content is a file in this repo, such as
// the game's list of items (ADR-011). The file is reviewed in the pull request
// that changes it, and the migrate role makes the table match it.
//
// A file is named `<schema>.<table>.tsv`: tab-separated, a line of column
// names, then one row per line. An empty field is NULL. Lines that start with
// "#" say where the data is from.

export const REFERENCE_DIR = new URL("../reference/", import.meta.url);

export interface ReferenceFile {
  columns: string[];
  /** One value per column. */
  rows: (string | null)[][];
}

const FILE_NAME = /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\.tsv$/;
const COLUMN = /^[a-z][a-z0-9_]*$/;
const ROWS_PER_INSERT = 5_000;

export function parseReference(text: string, name = "reference file"): ReferenceFile {
  const lines = text.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
  const columns = lines.shift()?.split("\t") ?? [];
  if (columns.length === 0 || !columns.every((c) => COLUMN.test(c)) || new Set(columns).size !== columns.length) {
    throw new Error(`${name} has no line of column names`);
  }
  const rows = lines.map((line, n) => {
    const fields = line.split("\t");
    if (fields.length !== columns.length) throw new Error(`${name}, row ${n + 1}: ${fields.length} fields for ${columns.length} columns`);
    return fields.map((field) => (field === "" ? null : field));
  });
  return { columns, rows };
}

export function formatReference(about: string[], file: { columns: string[]; rows: (string | number | boolean | null)[][] }): string {
  const field = (value: string | number | boolean | null) => {
    const text = value === null ? "" : String(value);
    if (/[\t\r\n]/.test(text)) throw new Error(`A field cannot hold a tab or a line break: ${JSON.stringify(text)}`);
    return text;
  };
  const rows = file.rows.map((row) => row.map(field).join("\t"));
  const bad = rows.find((row) => row.startsWith("#"));
  if (bad) throw new Error(`A row cannot start with "#": ${bad}`);
  return [...about.map((line) => `# ${line}`), file.columns.join("\t"), ...rows, ""].join("\n");
}

export async function readReference(table: string, dir: URL = REFERENCE_DIR): Promise<ReferenceFile> {
  return parseReference(await readFile(new URL(`${table}.tsv`, dir), "utf8"), table);
}

/**
 * Makes every reference table match its file. A file that was loaded before and
 * has not changed costs one read. A changed one replaces the table's rows in
 * one transaction, so readers see the old list or the new one. Called with the
 * migration lock held.
 */
export async function loadReferenceData(client: pg.Client, dir: URL = REFERENCE_DIR): Promise<string[]> {
  const files = (await readdir(dir)).filter((name) => name.endsWith(".tsv")).sort();
  await client.query("CREATE TABLE IF NOT EXISTS reference_data (id text PRIMARY KEY, sha256 text NOT NULL, loaded_at timestamptz NOT NULL DEFAULT now())");
  const known = new Map((await client.query<{ id: string; sha256: string }>("SELECT id, sha256 FROM reference_data")).rows.map((r) => [r.id, r.sha256]));
  const loaded: string[] = [];
  for (const name of files) {
    const [, schema, table] = FILE_NAME.exec(name) ?? [];
    if (!schema || !table) throw new Error(`reference file ${name} is not named <schema>.<table>.tsv`);
    const text = await readFile(new URL(name, dir), "utf8");
    const sha256 = createHash("sha256").update(text).digest("hex");
    if (known.get(name) === sha256) continue;

    const { columns, rows } = parseReference(text, name);
    const target = `"${schema}"."${table}"`;
    const list = columns.map((c) => `"${c}"`).join(", ");
    await client.query("BEGIN");
    try {
      await client.query(`DELETE FROM ${target}`);
      for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
        const chunk = rows.slice(i, i + ROWS_PER_INSERT).map((row) => Object.fromEntries(columns.map((c, n) => [c, row[n]])));
        // Postgres turns each text field into its column's type.
        await client.query(`INSERT INTO ${target} (${list}) SELECT ${list} FROM json_populate_recordset(NULL::${target}, $1::json)`, [JSON.stringify(chunk)]);
      }
      await client.query(
        "INSERT INTO reference_data (id, sha256) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET sha256 = excluded.sha256, loaded_at = now()",
        [name, sha256],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`reference file ${name} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    // The planner needs to know the table is no longer empty.
    await client.query(`ANALYZE ${target}`);
    loaded.push(name);
  }
  return loaded;
}
