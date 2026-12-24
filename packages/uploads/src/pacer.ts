import { setImmediate as nextTurn } from "node:timers/promises";

// The web process serves everyone's pages on the one thread that also reads
// uploads. Reading is cut into short slices with a turn of the event loop
// between them, so a page waits milliseconds, not seconds. Only work counts:
// time spent waiting for the network does not.

const SLICE_MS = 8;

export class Pacer {
  private since: number | null = null;
  private spent = 0;
  /** The longest run of work without a turn of the loop, in ms. */
  longest = 0;

  start(): void {
    this.since = performance.now();
  }

  stop(): void {
    if (this.since === null) return;
    this.spent += performance.now() - this.since;
    this.since = null;
    this.longest = Math.max(this.longest, this.spent);
  }

  /** True when the current slice is used up. */
  get due(): boolean {
    return this.spent + (this.since === null ? 0 : performance.now() - this.since) >= SLICE_MS;
  }

  /** Gives everyone else a turn. */
  async pause(): Promise<void> {
    const running = this.since !== null;
    this.stop();
    await nextTurn();
    this.spent = 0;
    if (running) this.start();
  }
}
