import { spawn } from "node:child_process";
import { Console } from "../utils/console";
import { LOG_LEVEL } from "../utils/config";

export interface RunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** Tail of combined stdout/stderr output. */
  output: string;
}

const OUTPUT_TAIL_BYTES = 64 * 1024;

/**
 * Runs an executable WITHOUT a shell. Arguments are passed as an array, so
 * nothing in them is ever interpreted by a shell.
 */
export function runProcess(
  executable: string,
  args: string[],
  options: { timeoutMs: number; cwd?: string },
): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    let output = "";
    let timedOut = false;
    const append = (chunk: Buffer) => {
      if (LOG_LEVEL === "debug") process.stdout.write(chunk);
      output += chunk.toString("utf8");
      if (output.length > OUTPUT_TAIL_BYTES * 2) {
        output = output.slice(-OUTPUT_TAIL_BYTES);
      }
    };

    const child = spawn(executable, args, {
      cwd: options.cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      Console.warn("Process timed out, killing it", executable);
      child.kill("SIGKILL");
    }, options.timeoutMs);

    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      resolvePromise({
        exitCode,
        signal,
        timedOut,
        output: output.slice(-OUTPUT_TAIL_BYTES),
      });
    });
  });
}

export class BusyError extends Error {}

/** Small counting semaphore with a bounded wait queue. */
export class Limiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  private readonly maxConcurrent: number;
  private readonly maxQueued: number;

  constructor(maxConcurrent: number, maxQueued: number) {
    this.maxConcurrent = maxConcurrent;
    this.maxQueued = maxQueued;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      if (this.queue.length >= this.maxQueued) {
        throw new BusyError("Server is busy, please try again in a moment.");
      }
      // The slot is handed over directly by the finishing task.
      await new Promise<void>((resolveWait) => this.queue.push(resolveWait));
    } else {
      this.active++;
    }
    try {
      return await task();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}
