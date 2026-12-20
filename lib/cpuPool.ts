// A small pool of Web Workers, each propagating a contiguous slice of the
// catalogue with sgp4.gl's f64 CPU path. Results are merged into one buffer.

import type { WorkerRequest, WorkerResponse } from "./sgp4.worker";

interface Slot {
  worker: Worker;
  start: number;
  end: number;
}

export class CpuPool {
  readonly threads: number;
  readonly ready: Promise<void>;
  isReady = false;
  private slots: Slot[] = [];
  private nextId = 1;
  private pending = new Map<number, { left: number; out: Float32Array; resolve: (b: Float32Array) => void; reject: (e: unknown) => void }>();

  constructor(tles: [string, string, string][], epochs: Float64Array, threads: number) {
    const n = tles.length;
    // No empty slices: with few objects (a fragmentation event's) ceil(n / threads) can
    // leave the last workers starting past the end (19 objects on 6 threads: 5 slices of 4).
    const size = Math.max(1, Math.ceil(n / Math.max(1, Math.min(threads, n))));
    this.threads = Math.max(1, Math.ceil(n / size));
    const readies: Promise<void>[] = [];
    for (let k = 0; k < this.threads; k++) {
      const start = k * size;
      const end = Math.min(n, start + size);
      const worker = new Worker(new URL("./sgp4.worker.ts", import.meta.url));
      const slot: Slot = { worker, start, end };
      this.slots.push(slot);
      readies.push(
        new Promise<void>((resolve, reject) => {
          worker.onerror = (e) => reject(e);
          worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
            const msg = e.data;
            if (msg.type === "ready") resolve();
            else this.onResult(slot, msg.id, msg.buf);
          };
        })
      );
      const req: WorkerRequest = { type: "init", tles: tles.slice(start, end), epochs: epochs.slice(start, end) };
      worker.postMessage(req);
    }
    this.ready = Promise.all(readies).then(() => {
      this.isReady = true;
    });
  }

  private onResult(slot: Slot, id: number, buf: Float32Array) {
    const job = this.pending.get(id);
    if (!job) return;
    job.out.set(buf, slot.start * 6);
    if (--job.left === 0) {
      this.pending.delete(id);
      job.resolve(job.out);
    }
  }

  /** Updates the epoch used for one object (global index). */
  setEpoch(index: number, epochMs: number) {
    for (const s of this.slots) {
      if (index >= s.start && index < s.end) {
        s.worker.postMessage({ type: "epoch", index: index - s.start, epochMs } satisfies WorkerRequest);
        return;
      }
    }
  }

  propagate(ms: number, count: number): Promise<Float32Array> {
    const id = this.nextId++;
    const out = new Float32Array(count * 6);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { left: this.slots.length, out, resolve, reject });
      for (const s of this.slots) s.worker.postMessage({ type: "prop", id, ms } satisfies WorkerRequest);
    });
  }

  /** Each object at its own time (`times[i]`, Unix ms; NaN skips the object). */
  propagateTimes(times: Float64Array): Promise<Float32Array> {
    const id = this.nextId++;
    const out = new Float32Array(times.length * 6);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { left: this.slots.length, out, resolve, reject });
      for (const s of this.slots) s.worker.postMessage({ type: "propt", id, times: times.slice(s.start, s.end) } satisfies WorkerRequest);
    });
  }

  dispose() {
    for (const s of this.slots) s.worker.terminate();
    for (const job of this.pending.values()) job.reject(new Error("pool disposed"));
    this.pending.clear();
  }
}
