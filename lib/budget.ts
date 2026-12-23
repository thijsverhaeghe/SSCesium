// Time budget of one serverless request (never import this from browser code).
//
// Vercel stops a function at its maxDuration (60 s here) and returns a 504 to
// the browser: whatever the function had downloaded but not yet stored is lost.
// So long downloads give every outside request a timeout that never runs past
// a hard deadline, skip optional work when little time is left, and keep the
// last seconds for storing the result.

export class Budget {
  readonly t0 = Date.now();
  private readonly laps: Record<string, number> = {};

  /** `hardMs`: no outside request runs past this (from the start). */
  constructor(readonly hardMs: number) {}

  elapsed(): number {
    return Date.now() - this.t0;
  }

  /** Time left before the hard deadline (ms). */
  left(): number {
    return this.hardMs - this.elapsed();
  }

  /** Timeout for one request: at most `capMs`, never past the hard deadline (at least 1 s). */
  timeout(capMs: number): number {
    return Math.max(1000, Math.min(capMs, this.left()));
  }

  /** Records the time since the start under `step` (for the logs). */
  lap(step: string) {
    this.laps[step] = this.elapsed();
  }

  /** The recorded steps, e.g. "signIn 0.8 s · reentry 3.1 s · saved 9.4 s". */
  summary(): string {
    return Object.entries(this.laps)
      .map(([k, ms]) => `${k} ${(ms / 1000).toFixed(1)} s`)
      .join(" · ");
  }
}

/** An outside request that timed out: a readable error, otherwise the error itself. */
export function timeoutError(e: unknown, what: string, timeoutMs: number): unknown {
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
    return new Error(`${what}: no answer within ${Math.round(timeoutMs / 1000)} s`);
  }
  return e;
}
