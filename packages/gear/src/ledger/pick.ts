import { FileRefused, type Key, type LuaEvents, type StringUse, type Value } from "@wow/uploads";

// Takes from a file only what a shape names, while the file streams past.
// Everything else, known to nobody here, is passed over without being kept, so
// memory is bounded by the shape and not by the file.

export type Scalar = "string" | "number" | "boolean";
export type Shape = Scalar | { fields: Readonly<Record<string, Shape>> } | Entries;
/** A table with many entries of one kind. */
interface Entries {
  each: Shape;
  /** Keys that count: numbers from the first to the last, or any text. */
  keys: readonly [first: number, last: number] | "text";
  /** More than this refuses the file. Only needed for text keys. */
  max?: { entries: number; code: string; message: string };
}

export type Table = Map<Key, Table | string | number | boolean>;

interface Level {
  shape: Shape;
  table: Table;
}

export class Picker implements LuaEvents {
  /** The file's table, once it was read. */
  root: Table | null = null;
  /** Entries the shape names that are not what it says. */
  skipped = 0;
  /** Null for a table that is passed over. */
  private readonly levels: (Level | null)[] = [];

  constructor(private readonly shape: Shape) {}

  /** The shape of an entry, or undefined when nobody asked for it. */
  private childOf(key: Key | null): Shape | undefined {
    const level = this.levels.at(-1);
    if (!level || key === null || typeof level.shape === "string") return undefined;
    if ("fields" in level.shape) return typeof key === "string" && Object.hasOwn(level.shape.fields, key) ? level.shape.fields[key] : undefined;
    const { keys, each, max } = level.shape;
    const counts = keys === "text" ? typeof key === "string" : Number.isInteger(key) && (key as number) >= keys[0] && (key as number) <= keys[1];
    if (!counts) {
      this.skipped++;
      return undefined;
    }
    if (max && level.table.size >= max.entries && !level.table.has(key)) throw new FileRefused(max.code, max.message);
    return each;
  }

  open(key: Key | null, depth: number): void {
    const shape = depth === 1 ? this.shape : this.childOf(key);
    if (shape === undefined || typeof shape === "string") {
      if (shape !== undefined) this.skipped++;
      this.levels.push(null);
      return;
    }
    const table: Table = new Map();
    if (depth === 1) this.root = table;
    else this.levels.at(-1)!.table.set(key!, table);
    this.levels.push({ shape, table });
  }

  close(): void {
    this.levels.pop();
  }

  string(key: Key | null, depth: number): StringUse {
    if (depth === 0) return "keep";
    const shape = this.childOf(key);
    if (shape === "string") return "keep";
    if (shape !== undefined) this.skipped++;
    return "skip";
  }

  value(key: Key | null, value: Value, depth: number): void {
    if (depth === 0 || value === null) return;
    const shape = this.childOf(key);
    if (shape === undefined) return;
    if (typeof value === shape) this.levels.at(-1)!.table.set(key!, value);
    else this.skipped++;
  }
}
