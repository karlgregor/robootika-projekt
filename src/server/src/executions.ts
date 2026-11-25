import { randomUUID } from "node:crypto";
import type { IntentDecision } from "./domain/commands.js";

type Status =
  | "queued"
  | "executing"
  | "succeeded"
  | "failed"
  | "unknown"
  | "expired";
export interface Execution {
  id: string;
  task: "command" | "display";
  kind: IntentDecision["kind"];
  command: string;
  replyText: string;
  inputLanguage?: "et" | "en";
  hardwareCommand?: string;
  status: Status;
  message: string;
  deadline: number;
}

// Single-controller prototype. Claims are never redelivered, even if their HTTP
// response is lost. Losing a result means unknown, never an automatic retry.
export class Executions {
  private readonly jobs = new Map<string, Execution>();
  constructor(private readonly now: () => number = Date.now) {}
  private expire(): void {
    for (const job of this.jobs.values()) {
      if (job.deadline > this.now()) continue;
      if (job.status === "queued") {
        job.status = "expired";
        job.message =
          job.task === "display"
            ? "ESP32 did not collect the reply in time."
            : "ESP32 did not collect the command in time. No command was sent to UNO.";
      } else if (job.status === "executing") {
        job.status = "unknown";
        job.message =
          job.task === "display"
            ? "OLED delivery confirmation timed out. No hardware action was requested."
            : "Execution confirmation timed out. Output state is unknown; check the device before retrying.";
      }
    }
  }
  busy(): boolean {
    this.expire();
    return [...this.jobs.values()].some(
      (j) => j.status === "queued" || j.status === "executing",
    );
  }
  create(
    decision: IntentDecision,
    hardwareCommand?: string,
  ): Execution | undefined {
    const task = decision.kind === "DEVICE_COMMAND" ? "command" : "display";
    this.expire();
    if (
      [...this.jobs.values()].some(
        (j) => j.status === "queued" || j.status === "executing",
      )
    )
      throw new Error("DEVICE_BUSY");
    const supported =
      !!hardwareCommand ||
      task === "display" ||
      ["LIGHT_ON", "LIGHT_OFF"].includes(decision.command);
    const job: Execution = {
      id: randomUUID(),
      ...(hardwareCommand ? { hardwareCommand } : {}),
      task,
      kind: decision.kind,
      command: decision.command,
      replyText: decision.replyText,
      inputLanguage: decision.inputLanguage ?? "et",
      status: supported ? "queued" : "failed",
      message: supported
        ? task === "display"
          ? "Waiting for OLED delivery."
          : "Waiting for ESP32."
        : "This command is not implemented on the device yet. No action was sent.",
      deadline: this.now() + 15_000,
    };
    this.jobs.set(job.id, job);
    if (this.jobs.size > 200) this.jobs.delete(this.jobs.keys().next().value!);
    return { ...job };
  }
  get(id: string): Execution | undefined {
    this.expire();
    const job = this.jobs.get(id);
    return job ? { ...job } : undefined;
  }
  claim(): (Execution & { executeWithinMs: number }) | null {
    this.expire();
    const job = [...this.jobs.values()].find((j) => j.status === "queued");
    if (!job) return null;
    job.status = "executing";
    job.message =
      job.task === "display"
        ? "ESP32 collected the reply; waiting for OLED confirmation."
        : "ESP32 collected the command; waiting for UNO confirmation.";
    job.deadline = this.now() + 15_000;
    return { ...job, executeWithinMs: 5000 };
  }
  complete(
    id: string,
    status: "succeeded" | "failed" | "unknown",
    message: string,
  ): boolean {
    this.expire();
    const job = this.jobs.get(id);
    if (!job) return false;
    // Identical result retries are safe. Late results cannot rewrite an unknown
    // outcome or cause a new execution.
    if (job.status !== "executing")
      return job.status === status && job.message === message;
    job.status = status;
    job.message = message;
    return true;
  }
}
