/**
 * Parse agy's own log for silently retried model requests.
 *
 * agy 1.5.18+ stops streaming "API error (attempt N)" notices; a failing
 * backend request is retried for minutes with no stdout/ACP output at all.
 * The only client-visible trace is agy's log line:
 *
 *   I1202 08:14:07.806013     519 run.go:308] Run: attempt 1 failed (...), retrying in 4s
 *
 * Reading the log lets a provider turn fail with the real cause (quota 429 or
 * a 5xx backend error) after a few attempts instead of waiting out the silence
 * watchdog. Format verified against pi-agy-tether's measured log parser and
 * agy 1.6.4's own `--log-file` output shape.
 */

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export interface AgyFailedAttempt {
  /** 1-based attempt number agy reports for its current model request. */
  attempt: number;
  /** agy's own words for the failure, bounded. */
  error: string;
  /** HTTP/gRPC status inferred from `error`, when recognizable. */
  status?: number;
}

export const MAX_FAILED_ATTEMPT_CHARS = 600;

/** Matches the failed-attempt line agy writes while retrying one request. */
const FAILED_ATTEMPT_LINE =
  /^[IWEF]\d{4} [\d:.]+\s+\d+ [^\]]*\] Run: attempt (\d+) failed \((.*)\), retrying in /;

/** HTTP status hidden in agy's error wording ("HTTP 503", "(code 429)", …). */
export function statusFromAttemptError(error: string): number | undefined {
  if (/RESOURCE_EXHAUSTED|ResourceExhausted/.test(error)) return 429;
  const direct = /\bHTTP (\d{3})\b|\(code (\d{3})\)|\bError (\d{3}), Message:/.exec(error);
  if (direct) {
    const status = Number(direct[1] ?? direct[2] ?? direct[3]);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  }
  if (/\bUNAVAILABLE\b|\(Unavailable\b/.test(error)) return 503;
  return undefined;
}

/** Parse one log line; returns undefined for every line that is not a retry. */
export function parseFailedAttemptLine(line: string): AgyFailedAttempt | undefined {
  const match = FAILED_ATTEMPT_LINE.exec(line);
  if (!match) return undefined;
  const attempt = Number(match[1]);
  if (!Number.isInteger(attempt) || attempt < 1) return undefined;
  const error = match[2]!
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_FAILED_ATTEMPT_CHARS);
  if (!error) return undefined;
  const status = statusFromAttemptError(error);
  return { attempt, error, ...(status === undefined ? {} : { status }) };
}

/** 5xx answers often clear on their own, so they get more attempts than quota. */
const BACKEND_ATTEMPT_FACTOR = 2;

/**
 * A terminal error once agy has failed a request `retries` times (quota) or
 * twice that (5xx). Returns undefined until then, or for statuses the policy
 * does not stop on.
 */
export function classifyFailedAttempt(
  failed: AgyFailedAttempt,
  retries: number,
): { kind: "quota" | "backend"; message: string } | undefined {
  if (retries <= 0 || failed.attempt < retries || failed.status === undefined) return undefined;
  if (failed.status === 429) {
    return {
      kind: "quota",
      message:
        `agy quota exceeded: Google answered HTTP 429 to agy's model request on ${failed.attempt} attempts ` +
        `(likely quota exhausted; check /agy usage for reset times): ${failed.error}`,
    };
  }
  if (failed.status >= 500 && failed.status <= 599 && failed.attempt >= retries * BACKEND_ATTEMPT_FACTOR) {
    return {
      kind: "backend",
      message:
        `agy backend unavailable: Google answered HTTP ${failed.status} to agy's model request on ` +
        `${failed.attempt} attempts: ${failed.error}`,
    };
  }
  return undefined;
}

/** Read the shared `PI_AGY_BACKEND_RETRIES` setting (default 3; 0 disables). */
export function resolveBackendRetries(override?: number): number {
  if (override !== undefined) {
    return Number.isInteger(override) && override >= 0 ? override : 3;
  }
  const raw = process.env.PI_AGY_BACKEND_RETRIES?.trim();
  if (!raw) return 3;
  const env = Number(raw);
  return Number.isInteger(env) && env >= 0 ? env : 3;
}

export interface BackendLogFailure {
  kind: "quota" | "backend";
  status: number;
  attempt: number;
  message: string;
}

async function readNewBytes(
  filePath: string,
  offset: number,
): Promise<{ text: string; nextOffset: number } | undefined> {
  let fh: FileHandle | undefined;
  try {
    fh = await open(filePath, "r");
    const { size } = await fh.stat();
    if (size <= offset) return undefined;
    const length = size - offset;
    const buffer = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await fh.read(buffer, read, length - read, offset + read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    if (read === 0) return undefined;
    return { text: buffer.subarray(0, read).toString("utf8"), nextOffset: offset + read };
  } catch {
    return undefined;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/**
 * Tails a warm agy child's `--log-file` while a turn phase waits for model
 * output, surfacing silently retried 429/5xx failures.
 */
export class BackendLogWatcher {
  readonly retries: number;
  private readonly watchMs: number;
  private logDir?: string;
  logPath?: string;
  private offset = 0;
  private partial = "";
  private timer?: NodeJS.Timeout;
  private inFlight = false;
  private phase?: {
    isAwaiting: () => boolean;
    onFailure: (failure: BackendLogFailure) => void;
  };

  constructor(options?: { watchMs?: number; retries?: number }) {
    this.watchMs = Math.max(1, options?.watchMs ?? 2_000);
    this.retries = resolveBackendRetries(options?.retries);
  }

  /** Allocate a private temp dir and `--log-file` path for a child process. */
  createLogFile(prefix: string): string | undefined {
    this.cleanup();
    if (this.retries <= 0) return undefined;
    try {
      this.logDir = mkdtempSync(path.join(os.tmpdir(), prefix));
      this.logPath = path.join(this.logDir, "agy.log");
      this.offset = 0;
      this.partial = "";
      return this.logPath;
    } catch {
      this.logDir = undefined;
      this.logPath = undefined;
      return undefined;
    }
  }

  /** Arm polling from the log's current end for one waiting phase. */
  arm(isAwaiting: () => boolean, onFailure: (failure: BackendLogFailure) => void): void {
    this.disarm();
    if (this.retries <= 0 || !this.logPath) return;
    // Start from the log's current end: retry lines written by an earlier
    // turn must never fail a fresh, healthy request.
    this.partial = "";
    try {
      this.offset = statSync(this.logPath).size;
    } catch {
      this.offset = 0;
    }
    this.phase = { isAwaiting, onFailure };
    this.timer = setInterval(() => {
      if (!this.phase?.isAwaiting()) {
        this.disarm();
        return;
      }
      void this.check();
    }, this.watchMs);
    this.timer.unref?.();
  }

  disarm(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.phase = undefined;
  }

  async check(): Promise<void> {
    const phase = this.phase;
    const logPath = this.logPath;
    if (this.inFlight || !phase || !logPath || !phase.isAwaiting()) return;
    this.inFlight = true;
    try {
      const chunk = await readNewBytes(logPath, this.offset);
      if (!chunk || this.logPath !== logPath || this.phase !== phase || !phase.isAwaiting()) return;
      this.offset = chunk.nextOffset;
      const lines = (this.partial + chunk.text).split("\n");
      this.partial = lines.pop() ?? "";
      for (const line of lines) {
        const failed = parseFailedAttemptLine(line);
        if (!failed) continue;
        const verdict = classifyFailedAttempt(failed, this.retries);
        if (!verdict) continue;
        this.disarm();
        phase.onFailure({
          kind: verdict.kind,
          status: failed.status!,
          attempt: failed.attempt,
          message: verdict.message,
        });
        return;
      }
    } finally {
      this.inFlight = false;
    }
  }

  /** Disarm and remove the temp log dir (retrying once for Windows file locks). */
  cleanup(): void {
    this.disarm();
    const dir = this.logDir;
    this.logDir = undefined;
    this.logPath = undefined;
    this.offset = 0;
    this.partial = "";
    if (!dir) return;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      const timer = setTimeout(() => {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // Best effort: a leftover private temp dir must never break teardown.
        }
      }, 500);
      timer.unref?.();
    }
  }
}
