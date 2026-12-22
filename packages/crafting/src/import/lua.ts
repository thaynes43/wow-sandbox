// Reads the data AllTheThings ships, which is Lua source: nested calls such as
// `n(340,{g={r(2542,{itemID=2697,learnedAt=50})}})`. This parses just enough
// Lua to walk that nesting. It never runs any of it; functions are skipped.

export interface LuaCall {
  type: "call";
  /** The function's name, or null when the callee is itself an expression. */
  name: string | null;
  callee: LuaValue | null;
  args: LuaValue[];
}
export interface LuaTable {
  type: "table";
  list: LuaValue[];
  keys: Map<string, LuaValue>;
}
export interface LuaName {
  type: "name";
  name: string;
}
export type LuaValue = number | string | LuaCall | LuaTable | LuaName;

type Token = { kind: "string" | "number" | "name" | "mark"; text: string };

const TOKEN = /\s+|--[^\n]*|("(?:\\[\s\S]|[^"\\])*")|(-?\d+(?:\.\d+)?)|([A-Za-z_][\w.]*)|([{}()[\],=;])/y;
const BLOCK_WORD = /"(?:\\[\s\S]|[^"\\])*"|--[^\n]*|\b(function|if|do|repeat|end|until)\b/g;

/** The index just after the `end` that closes the function starting at `from`. */
function skipFunction(source: string, from: number): number {
  BLOCK_WORD.lastIndex = from;
  let depth = 0;
  for (let m = BLOCK_WORD.exec(source); m; m = BLOCK_WORD.exec(source)) {
    if (!m[1]) continue;
    depth += m[1] === "end" || m[1] === "until" ? -1 : 1;
    if (depth === 0) return BLOCK_WORD.lastIndex;
  }
  throw new Error("Lua function without an end");
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(source);
    if (!m) throw new Error(`Unexpected Lua: ${JSON.stringify(source.slice(i, i + 40))}`);
    if (m[3] === "function") {
      i = skipFunction(source, i);
      tokens.push({ kind: "name", text: "function" });
      continue;
    }
    i = TOKEN.lastIndex;
    if (m[1] !== undefined) tokens.push({ kind: "string", text: m[1].slice(1, -1) });
    else if (m[2] !== undefined) tokens.push({ kind: "number", text: m[2] });
    else if (m[3] !== undefined) tokens.push({ kind: "name", text: m[3] });
    else if (m[4] !== undefined) tokens.push({ kind: "mark", text: m[4] });
  }
  return tokens;
}

class Parser {
  private at = 0;
  constructor(private readonly tokens: Token[]) {}

  private is(mark: string, ahead = 0): boolean {
    const t = this.tokens[this.at + ahead];
    return t?.kind === "mark" && t.text === mark;
  }

  private take(mark: string): void {
    if (!this.is(mark)) throw new Error(`Expected ${mark} in Lua, found ${this.tokens[this.at]?.text ?? "the end"}`);
    this.at++;
  }

  private args(): LuaValue[] {
    this.take("(");
    const out: LuaValue[] = [];
    while (!this.is(")")) {
      out.push(this.value());
      if (!this.is(")")) this.take(",");
    }
    this.take(")");
    return out;
  }

  private calls(first: LuaValue): LuaValue {
    let value = first;
    while (this.is("(")) {
      const name = typeof value === "object" && value.type === "name" ? value.name : null;
      value = { type: "call", name, callee: name === null ? value : null, args: this.args() };
    }
    return value;
  }

  value(): LuaValue {
    const t = this.tokens[this.at++];
    if (!t) throw new Error("Lua ends too early");
    if (t.kind === "string") return t.text;
    if (t.kind === "number") return Number(t.text);
    if (t.kind === "name") return this.calls({ type: "name", name: t.text });
    if (t.text === "(") {
      const inner = this.value();
      this.take(")");
      return this.calls(inner);
    }
    if (t.text !== "{") throw new Error(`Unexpected ${t.text} in Lua`);
    const table: LuaTable = { type: "table", list: [], keys: new Map() };
    while (!this.is("}")) {
      if (this.is("[")) {
        this.at++;
        const key = this.value();
        this.take("]");
        this.take("=");
        table.keys.set(String(key), this.value());
      } else if (this.tokens[this.at]?.kind === "name" && this.is("=", 1)) {
        const key = this.tokens[this.at]!.text;
        this.at += 2;
        table.keys.set(key, this.value());
      } else table.list.push(this.value());
      if (!this.is("}")) {
        if (this.is(";")) this.at++;
        else this.take(",");
      }
    }
    this.take("}");
    return table;
  }
}

export function parseLuaValue(source: string): LuaValue {
  return new Parser(tokenize(source)).value();
}

/** Every `categories.<Name>=<value>` in an AllTheThings category file. */
export function parseCategories(source: string): Map<string, LuaValue> {
  const out = new Map<string, LuaValue>();
  const starts = [...source.matchAll(/^categories\.(\w+)=/gm)];
  for (const [n, m] of starts.entries()) {
    const rest = source.slice(m.index + m[0].length, starts[n + 1]?.index ?? source.length);
    // The last one is followed by the end of the enclosing function.
    const end = rest.search(/\nend\)/);
    out.set(m[1]!, parseLuaValue(end >= 0 ? rest.slice(0, end) : rest));
  }
  return out;
}
