import { ExportRefused } from "./errors.js";

// A strict, streaming reader for the Lua that World of Warcraft writes to
// SavedVariables files. It is a tokenizer plus a small grammar for literals:
// tables, strings, numbers, true, false, nil and comments. It never evaluates
// anything: an operator, a call, a function or any other name ends the read.
//
// Two shapes are accepted: a file of assignments (`Name = value`), and a chunk
// that is one `return value`, which is how Auctioneer packs its listings into
// strings. Bytes arrive in pieces of any size, and nothing is kept but the
// token being read, so memory does not grow with the file.

/** What to do with a string value: collect it, pass over it, or stream its content. */
export type StringUse = "keep" | "skip" | ((content: Uint8Array, last: boolean) => void);

export type Key = string | number;
export type Value = string | number | boolean | null;

export interface LuaEvents {
  /** `Name =` at the top level. */
  assign?(name: string): void;
  /** A table opened. `key` is null for the top-level value. `depth` is 1 for it. */
  open(key: Key | null, depth: number): void;
  close(depth: number): void;
  /** A value inside the table at `depth` (0 for a top-level value). */
  value(key: Key | null, value: Value, depth: number): void;
  /** Asked when a string value starts. Default "skip". A skipped or streamed string raises no value event. */
  string?(key: Key | null, depth: number): StringUse;
}

export interface LuaReaderOptions {
  shape: "assignments" | "return";
  maxDepth: number;
  /** Longest string that is collected, in bytes. */
  maxString: number;
}

const enum Mode {
  Normal,
  String,
  Escape,
  EscapeDigits,
  Number,
  Word,
  Dash,
  CommentStart,
  LineComment,
  BlockComment,
  BlockCommentEnd,
}

const enum Expect {
  /** A name or the end (assignments), or `return` (return). */
  Statement,
  Equals,
  /** A top-level value. */
  TopValue,
  /** Nothing more. */
  End,
  /** In a table: a value, a key or `}`. */
  Entry,
  KeyValue,
  KeyClose,
  KeyEquals,
  EntryValue,
  /** `,`, `;` or `}`. */
  Separator,
}

const MAX_WORD = 64;
const MAX_NUMBER = 64;
const SPACE = new Uint8Array(256);
for (const c of [9, 10, 11, 12, 13, 32]) SPACE[c] = 1;
const WORD = new Uint8Array(256);
for (let c = 48; c < 58; c++) WORD[c] = 1;
for (let c = 65; c < 91; c++) WORD[c] = WORD[c + 32] = 1;
WORD[95] = 1;
const NUMBER = new Uint8Array(256);
for (const c of "0123456789.+-eExXabcdfABCDF") NUMBER[c.charCodeAt(0)] = 1;

const broken = () => new ExportRefused("broken", "The file is damaged. Copy it again and retry.");
const cutShort = () => new ExportRefused("cut_short", "The file is cut short. Copy it again after closing the game.");

const NUMBER_SHAPE = /^-?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|0[xX][0-9a-fA-F]+)$/;

export class LuaReader {
  private mode = Mode.Normal;
  private expect: Expect;
  /** Next positional index per open table. */
  private counters: number[] = [];
  private key: Key | null = null;
  private inKey = false;

  // The token being read.
  private quote = 0;
  private use: StringUse = "skip";
  private readonly text: Buffer;
  private textLength = 0;
  private escape = 0;
  private escapeDigits = 0;
  private integer = 0;
  private integerDigits = 0;
  private simple = true;
  private negative = false;

  /** Unescaped content on its way to a streaming string consumer. */
  private readonly out = new Uint8Array(16 * 1024);
  private outLength = 0;

  constructor(
    private readonly events: LuaEvents,
    private readonly options: LuaReaderOptions,
  ) {
    this.expect = Expect.Statement;
    this.text = Buffer.alloc(Math.max(options.maxString, MAX_WORD, MAX_NUMBER));
  }

  push(chunk: Uint8Array): void {
    let i = 0;
    const n = chunk.length;
    while (i < n) {
      const c = chunk[i]!;
      switch (this.mode) {
        case Mode.Normal:
          i++;
          if (SPACE[c]) break;
          this.start(c);
          break;

        case Mode.String:
          i = this.readString(chunk, i);
          break;

        case Mode.Escape:
          i++;
          this.readEscape(c);
          break;

        case Mode.EscapeDigits:
          if (c >= 48 && c < 58 && this.escapeDigits < 3) {
            this.escape = this.escape * 10 + c - 48;
            this.escapeDigits++;
            i++;
          } else {
            if (this.escape > 255) throw broken();
            this.emit(this.escape);
            this.mode = Mode.String;
          }
          break;

        case Mode.Number:
          if (c >= 48 && c < 58 && this.simple) {
            this.integer = this.integer * 10 + c - 48;
            if (++this.integerDigits > 15) this.toText();
            i++;
          } else if (NUMBER[c]) {
            if (this.simple) this.toText();
            this.addText(c, MAX_NUMBER);
            i++;
          } else {
            this.endNumber();
          }
          break;

        case Mode.Word:
          if (WORD[c]) {
            this.addText(c, MAX_WORD);
            i++;
          } else {
            this.endWord();
          }
          break;

        case Mode.Dash:
          // `-` starts a comment or a negative number.
          if (c === 45) {
            this.mode = Mode.CommentStart;
            i++;
          } else {
            this.beginNumber(true);
          }
          break;

        case Mode.CommentStart:
          if (this.escape === 0 && c === 91) {
            this.escape = 1;
            i++;
          } else if (this.escape === 1 && c === 91) {
            this.mode = Mode.BlockComment;
            i++;
          } else {
            this.mode = Mode.LineComment;
          }
          break;

        case Mode.LineComment: {
          const end = chunk.indexOf(10, i);
          if (end < 0) return;
          i = end + 1;
          this.mode = Mode.Normal;
          break;
        }

        case Mode.BlockComment: {
          const end = chunk.indexOf(93, i);
          if (end < 0) return;
          i = end + 1;
          this.mode = Mode.BlockCommentEnd;
          break;
        }

        case Mode.BlockCommentEnd:
          if (c === 93) {
            this.mode = Mode.Normal;
            i++;
          } else {
            this.mode = Mode.BlockComment;
          }
          break;
      }
    }
    if (this.outLength > 0) this.flush(false);
  }

  /** The input is over. Throws unless it ended where a chunk may end. */
  end(): void {
    if (this.mode === Mode.Number) this.endNumber();
    else if (this.mode === Mode.Word) this.endWord();
    else if (this.mode === Mode.LineComment || this.mode === Mode.CommentStart) this.mode = Mode.Normal;
    if (this.mode !== Mode.Normal) throw cutShort();
    const done = this.expect === Expect.End || (this.expect === Expect.Statement && this.options.shape === "assignments");
    if (!done) throw cutShort();
  }

  // --- tokens -------------------------------------------------------------

  private start(c: number): void {
    switch (c) {
      case 123: // {
        return this.openTable();
      case 125: // }
        return this.closeTable();
      case 44: // ,
      case 59: // ;
        if (this.expect === Expect.Separator) this.expect = Expect.Entry;
        else if (!(c === 59 && this.expect === Expect.Statement)) throw broken();
        return;
      case 91: // [
        if (this.expect !== Expect.Entry) throw broken();
        this.expect = Expect.KeyValue;
        return;
      case 93: // ]
        if (this.expect !== Expect.KeyClose) throw broken();
        this.expect = Expect.KeyEquals;
        return;
      case 61: // =
        if (this.expect === Expect.KeyEquals) this.expect = Expect.EntryValue;
        else if (this.expect === Expect.Equals) this.expect = Expect.TopValue;
        else throw broken();
        return;
      case 34: // "
      case 39: // '
        return this.openString(c);
      case 45: // -
        this.mode = Mode.Dash;
        this.escape = 0;
        return;
    }
    if ((c >= 48 && c < 58) || c === 46) {
      this.beginNumber(false);
      if (c === 46) {
        this.toText();
        this.addText(c, MAX_NUMBER);
      } else {
        this.integer = c - 48;
        this.integerDigits = 1;
      }
      return;
    }
    if (WORD[c]) {
      this.mode = Mode.Word;
      this.textLength = 0;
      this.addText(c, MAX_WORD);
      return;
    }
    throw broken();
  }

  private beginNumber(negative: boolean): void {
    this.mode = Mode.Number;
    this.negative = negative;
    this.simple = true;
    this.integer = 0;
    this.integerDigits = 0;
    this.textLength = 0;
  }

  /** The number is not a short plain integer: collect its text instead. */
  private toText(): void {
    this.simple = false;
    if (this.integerDigits > 0) {
      // Leading zeros are lost here, which only matters to `0x`; keep that one.
      this.textLength = this.text.write(String(this.integer), 0, "latin1");
    }
  }

  private endNumber(): void {
    this.mode = Mode.Normal;
    let value: number;
    if (this.simple) {
      if (this.integerDigits === 0) throw broken();
      value = this.integer;
    } else {
      const text = this.text.toString("latin1", 0, this.textLength);
      if (!NUMBER_SHAPE.test(text)) throw broken();
      value = Number(text);
    }
    if (this.negative) value = -value;
    if (this.expect === Expect.KeyValue) {
      this.key = value;
      this.expect = Expect.KeyClose;
      return;
    }
    this.takeValue(value);
  }

  private endWord(): void {
    this.mode = Mode.Normal;
    const word = this.text.toString("latin1", 0, this.textLength);
    if (this.expect === Expect.Statement) {
      if (this.options.shape === "return") {
        if (word !== "return") throw broken();
        this.expect = Expect.TopValue;
      } else {
        if (isLiteral(word) || word === "return") throw broken();
        this.events.assign?.(word);
        this.expect = Expect.Equals;
      }
      return;
    }
    if (word === "true") return this.takeValue(true);
    if (word === "false") return this.takeValue(false);
    if (word === "nil") return this.takeValue(null);
    // C prints these for non-finite numbers; nothing we use can be one.
    if (word === "inf" || word === "nan") return this.takeValue(Number.NaN);
    throw broken();
  }

  private addText(c: number, max: number): void {
    if (this.textLength >= max) throw broken();
    this.text[this.textLength++] = c;
  }

  // --- strings ------------------------------------------------------------

  private openString(quote: number): void {
    if (this.expect === Expect.KeyValue) {
      this.inKey = true;
      this.use = "keep";
    } else {
      this.placeValue();
      this.inKey = false;
      this.use = this.events.string?.(this.key, this.counters.length) ?? "skip";
    }
    this.quote = quote;
    this.mode = Mode.String;
    this.textLength = 0;
    this.outLength = 0;
  }

  /** Reads string content from `i`; returns where it stopped. */
  private readString(chunk: Uint8Array, i: number): number {
    const quote = this.quote;
    const n = chunk.length;
    const from = i;
    let c = 0;
    while (i < n) {
      c = chunk[i]!;
      if (c === quote || c === 92 || c === 10) break;
      i++;
    }
    if (i > from && this.use !== "skip") this.emitRange(chunk, from, i);
    if (i === n) return i;
    if (c === 92) {
      this.mode = Mode.Escape;
      return i + 1;
    }
    if (c === 10) throw broken();
    this.endString();
    return i + 1;
  }

  private readEscape(c: number): void {
    this.mode = Mode.String;
    switch (c) {
      case 110: // n
        return this.emit(10);
      case 114: // r
        return this.emit(13);
      case 116: // t
        return this.emit(9);
      case 97: // a
        return this.emit(7);
      case 98: // b
        return this.emit(8);
      case 102: // f
        return this.emit(12);
      case 118: // v
        return this.emit(11);
      case 34:
      case 39:
      case 92:
      case 10:
        return this.emit(c);
    }
    if (c >= 48 && c < 58) {
      this.mode = Mode.EscapeDigits;
      this.escape = c - 48;
      this.escapeDigits = 1;
      return;
    }
    throw broken();
  }

  private emit(c: number): void {
    if (this.use === "skip") return;
    if (this.use === "keep") return this.addText(c, this.options.maxString);
    if (this.outLength === this.out.length) this.flush(false);
    this.out[this.outLength++] = c;
  }

  private emitRange(chunk: Uint8Array, from: number, to: number): void {
    if (this.use === "keep") {
      if (this.textLength + to - from > this.options.maxString) throw broken();
      for (let i = from; i < to; i++) this.text[this.textLength++] = chunk[i]!;
      return;
    }
    while (from < to) {
      if (this.outLength === this.out.length) this.flush(false);
      const take = Math.min(to - from, this.out.length - this.outLength);
      if (take < 64) for (let i = 0; i < take; i++) this.out[this.outLength + i] = chunk[from + i]!;
      else this.out.set(chunk.subarray(from, from + take), this.outLength);
      this.outLength += take;
      from += take;
    }
  }

  private flush(last: boolean): void {
    const content = this.out.subarray(0, this.outLength);
    this.outLength = 0;
    if (typeof this.use === "function") this.use(content, last);
  }

  private endString(): void {
    this.mode = Mode.Normal;
    if (this.inKey) {
      this.inKey = false;
      this.key = this.text.toString("utf8", 0, this.textLength);
      this.expect = Expect.KeyClose;
      return;
    }
    const key = this.key;
    if (typeof this.use === "function") this.flush(true);
    else if (this.use === "keep") this.events.value(key, this.text.toString("utf8", 0, this.textLength), this.counters.length);
    this.use = "skip";
    this.valueDone();
  }

  // --- grammar ------------------------------------------------------------

  /** Checks a value may stand here, and gives a positional one its index. */
  private placeValue(): void {
    if (this.expect === Expect.Entry) {
      this.key = this.counters[this.counters.length - 1]!++;
    } else if (this.expect === Expect.TopValue) {
      this.key = null;
    } else if (this.expect !== Expect.EntryValue) {
      throw broken();
    }
  }

  private valueDone(): void {
    if (this.counters.length > 0) this.expect = Expect.Separator;
    else this.expect = this.options.shape === "return" ? Expect.End : Expect.Statement;
  }

  private takeValue(value: Value): void {
    this.placeValue();
    this.events.value(this.key, value, this.counters.length);
    this.valueDone();
  }

  private openTable(): void {
    this.placeValue();
    if (this.counters.length >= this.options.maxDepth) {
      throw new ExportRefused("too_deep", "The file is nested too deeply to be an Auctioneer scan.");
    }
    this.counters.push(1);
    this.expect = Expect.Entry;
    this.events.open(this.key, this.counters.length);
  }

  private closeTable(): void {
    if (this.counters.length === 0 || (this.expect !== Expect.Entry && this.expect !== Expect.Separator)) throw broken();
    this.events.close(this.counters.length);
    this.counters.pop();
    this.valueDone();
  }
}

function isLiteral(word: string): boolean {
  return word === "true" || word === "false" || word === "nil";
}
