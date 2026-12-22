import { describe, expect, it } from "vitest";
import { ExportRefused } from "./errors.js";
import { LuaReader, type Key, type StringUse, type Value } from "./lua-reader.js";

type Tree = { [key: string]: Tree | Value };

/** Builds the value back from events, feeding `size` bytes at a time. */
function read(text: string, options: { size?: number; shape?: "assignments" | "return"; use?: StringUse } = {}): Tree {
  const root: Tree = {};
  const stack: Tree[] = [root];
  let name = "value";
  const reader = new LuaReader(
    {
      assign: (n) => void (name = n),
      open(key: Key | null) {
        const table: Tree = {};
        stack.at(-1)![String(key ?? name)] = table;
        stack.push(table);
      },
      close: () => void stack.pop(),
      value: (key, value) => void (stack.at(-1)![String(key ?? name)] = value),
      string: () => options.use ?? "keep",
    },
    { shape: options.shape ?? "assignments", maxDepth: 5, maxString: 100 },
  );
  const bytes = Buffer.from(text, "utf8");
  const size = options.size ?? bytes.length;
  for (let i = 0; i < bytes.length; i += Math.max(1, size)) reader.push(bytes.subarray(i, i + Math.max(1, size)));
  reader.end();
  return root;
}

function refusal(text: string, shape: "assignments" | "return" = "assignments"): string {
  try {
    read(text, { shape });
  } catch (error) {
    if (error instanceof ExportRefused) return error.code;
    throw error;
  }
  return "accepted";
}

const SAMPLE = `
-- a comment
Data = {
["name"] = "Bard\\'s \\"Best\\" Boots", -- [1]
["path"] = "a\\\\b\\nc\\065\\t",
['single'] = 'quoted "text"',
[0] = -12,
[7] = 1.5e3,
["hex"] = 0x1F,
["small"] = -878489.8570000001,
["gone"] = nil --[[ skipped
recursive ] table ]],
["yes"] = true, ["no"] = false;
{ 1, 2, "drei", { } },
"zwölf",
}
Other = 5
`;

describe("the Lua reader", () => {
  const expected = {
    Data: {
      name: `Bard's "Best" Boots`,
      path: "a\\b\ncA\t",
      single: 'quoted "text"',
      "0": -12,
      "7": 1500,
      hex: 31,
      small: -878489.8570000001,
      gone: null,
      yes: true,
      no: false,
      "1": { "1": 1, "2": 2, "3": "drei", "4": {} },
      "2": "zwölf",
    },
    Other: 5,
  };

  it("reads every literal the game writes", () => {
    expect(read(SAMPLE)).toEqual(expected);
  });

  it("reads the same wherever the pieces are cut", () => {
    for (const size of [1, 2, 3, 7]) expect(read(SAMPLE, { size })).toEqual(expected);
  });

  it("reads a packed block and nothing after it", () => {
    expect(read(`return {{1,nil,"x",},{2,},}`, { shape: "return" })).toEqual({ value: { "1": { "1": 1, "2": null, "3": "x" }, "2": { "1": 2 } } });
    expect(refusal("return {} return {}", "return")).toBe("broken");
    expect(refusal("return 1; os.exit()", "return")).toBe("broken");
    expect(refusal("Data = {}", "return")).toBe("broken");
  });

  it("streams a string's content unescaped, across pieces and longer than any buffer", () => {
    const long = `${"abc\\\"d\\\\".repeat(20_000)}`;
    for (const size of [5, 1000, 1 << 20]) {
      const parts: Buffer[] = [];
      let ends = 0;
      read(`S = "${long}"`, {
        size,
        use: (content, last) => {
          parts.push(Buffer.from(content));
          if (last) ends++;
        },
      });
      expect(Buffer.concat(parts).toString()).toBe(`abc"d\\`.repeat(20_000));
      expect(ends).toBe(1);
    }
  });

  it("evaluates nothing: any code ends the read", () => {
    for (const code of [
      `Data = os.execute("rm -rf /")`,
      `Data = (function() return {} end)()`,
      `Data = { a = 1 }`,
      `Data = "a" .. "b"`,
      `Data = 1 + 1`,
      `Data = #"abc"`,
      `Data = { [f()] = 1 }`,
      `Data = { print }`,
      `Data = [[long string]]`,
      `while true do end`,
      `local Data = {}`,
      `Data = {} Data.x = 1`,
      `return {}`,
      `Data = - -1`,
      `Data = 1.2.3`,
      `Data = 0x`,
      `Data = {,}`,
      `Data = { 1 2 }`,
      `Data = { [1 = 2 }`,
      `Data = { ["a"] 2 }`,
      `Data = "\\q"`,
      `Data = "\\999"`,
      `Data = "line\nbreak"`,
      `Data = }`,
      `Data == {}`,
      `\u0000Data = {}`,
    ]) {
      expect(refusal(code), code).toBe("broken");
    }
  });

  it("tells a cut-off file from a damaged one", () => {
    for (let i = SAMPLE.indexOf("Data =") + 7; i < SAMPLE.indexOf("}\nOther"); i += 5) expect(["cut_short", "broken"], `cut at ${i}`).toContain(refusal(SAMPLE.slice(0, i)));
    expect(refusal(`Data = { ["a"] = "unfinished`)).toBe("cut_short");
    expect(refusal(`Data = { ["a"] = 1,`)).toBe("cut_short");
    expect(refusal(`Data = {} --[[ never closed`)).toBe("cut_short");
  });

  it("bounds depth, strings, names and numbers", () => {
    expect(refusal(`Data = ${"{".repeat(5)}${"}".repeat(5)}`)).toBe("accepted");
    expect(refusal(`Data = ${"{".repeat(6)}${"}".repeat(6)}`)).toBe("too_deep");
    expect(refusal(`Data = ${"{".repeat(1_000_000)}`)).toBe("too_deep");
    expect(refusal(`Data = "${"x".repeat(101)}"`)).toBe("broken");
    expect(refusal(`Data = { ["${"k".repeat(101)}"] = 1 }`)).toBe("broken");
    expect(refusal(`${"D".repeat(65)} = 1`)).toBe("broken");
    expect(refusal(`Data = ${"9".repeat(65)}`)).toBe("broken");
  });
});
