import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { JobId, JobView } from "@deepseek-ai/dsh-jobs";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type { HarnessQueries, JobSummary } from "../../provider/server/protocol.js";

export function jobSummary(view: JobView): JobSummary {
  return {
    id: String(view.id),
    kind: view.kind,
    label: view.label,
    ...(view.description?.trim() ? { description: view.description } : {}),
    status: view.status,
    ...(view.progress ? { progress: view.progress } : {}),
    ...(view.detail ? { detail: view.detail } : {}),
    startedAt: view.startedAt,
    ...(view.finishedAt !== undefined ? { finishedAt: view.finishedAt } : {}),
    outputBytes: view.output.total,
  };
}

const RUNNING = new Set(["running", "stopping"]);

/**
 * The agent's dsh background jobs, for the plugin's jobs list. Output is read with the
 * non-consuming `readAt`, so the model's own `job_output` cursor is never moved.
 */
export class JobsController {
  constructor(
    private readonly ctx: Context,
    private readonly agent: () => Agent,
  ) {}

  private get owner(): SessionId {
    return this.agent().session.id;
  }

  list(): JobSummary[] {
    try {
      return this.ctx.jobs.list(this.owner).map(jobSummary);
    } catch {
      return [];
    }
  }

  /** Whether a job still runs; Paseo must not release the runtime while one does. */
  hasRunning(): boolean {
    return this.list().some((job) => RUNNING.has(job.status));
  }

  /** Calls `onChange` when a job starts, changes state, or goes away (not on every output chunk). */
  watch(owner: SessionId, onChange: () => void): () => void {
    return this.ctx.jobs.events.subscribe({ owner }, (event) => {
      if (event.type !== "output") onChange();
    });
  }

  output(params: HarnessQueries["jobs.output"]["params"]): HarnessQueries["jobs.output"]["result"] {
    const id = params.jobId as JobId;
    const job = this.ctx.jobs.get(id, this.owner);
    const read = this.ctx.jobs.readAt(id, params.from ?? job.output.earliest, this.owner);
    return {
      job: jobSummary(job),
      chunks: read.chunks.map((chunk) => ({
        text: chunk.text,
        ...(chunk.channel ? { channel: chunk.channel } : {}),
        ...(chunk.gapBefore ? { gapBefore: true } : {}),
      })),
      next: read.next,
      lossy: read.lossy,
    };
  }

  kill(params: HarnessQueries["jobs.kill"]["params"]): HarnessQueries["jobs.kill"]["result"] {
    return { outcome: this.ctx.jobs.kill(params.jobId as JobId, this.owner, "cancelled by the user") };
  }
}
