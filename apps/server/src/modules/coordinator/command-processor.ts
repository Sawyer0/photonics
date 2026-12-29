import { createHash, randomUUID } from "node:crypto";
import { toUtcIso, type Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import { LockConflictError } from "../../infra/errors.js";
import type {
  CampaignCommandRow,
  CommandInboxRepo,
} from "../../infra/db/repositories/command-inbox.repo.js";

const DEFAULT_LEASE_TTL_MS = 30_000;

export interface CommandProcessorOptions {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly inbox: CommandInboxRepo;
  readonly workerToken?: string;
  readonly leaseTtlMs?: number;
}

export interface SubmitCommandParams {
  readonly campaignId: string;
  readonly commandType: string;
  readonly idempotencyKey?: string;
  readonly input?: unknown;
}

export type CommandExecutor<T> = (command: CampaignCommandRow) => Promise<T>;

export class CommandProcessor {
  private readonly db: DbClient;
  private readonly clock: Clock;
  private readonly inbox: CommandInboxRepo;
  private readonly workerToken: string;
  private readonly leaseTtlMs: number;
  private readonly localQueues = new Map<string, Promise<unknown>>();
  private readonly executors = new Map<string, CommandExecutor<unknown>>();

  public constructor(options: CommandProcessorOptions) {
    this.db = options.db;
    this.clock = options.clock;
    this.inbox = options.inbox;
    this.workerToken = options.workerToken ?? `worker-${randomUUID()}`;
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  }

  public getWorkerToken(): string {
    return this.workerToken;
  }

  public async execute<T>(
    params: SubmitCommandParams,
    executor: () => Promise<T>,
  ): Promise<T> {
    const nowIso = this.clock.now().toISOString();
    const commandId = `cmd-${randomUUID()}`;
    const idempotencyKey = params.idempotencyKey ?? `internal-${commandId}`;
    const inputJson = JSON.stringify(params.input ?? null);
    const requestHash = createHash("sha256").update(inputJson).digest("hex");

    const accepted = await this.inbox.acceptCommand(this.db, {
      commandId,
      campaignId: params.campaignId,
      commandType: params.commandType,
      idempotencyKey,
      requestHash,
      inputJson,
      nowIso,
    });

    if (accepted.status === "CONFLICT") {
      throw new LockConflictError(
        `Idempotency conflict for key ${idempotencyKey} on campaign ${params.campaignId}`,
      );
    }

    if (accepted.status === "DUPLICATE") {
      if (accepted.command.status === "COMPLETED") {
        return this.parseResult<T>(accepted.command.result_json);
      }
      if (accepted.command.status === "FAILED") {
        throw new Error(
          accepted.command.error_message ??
            `Command ${accepted.command.command_id} failed`,
        );
      }
    }

    const targetCommandId = accepted.command.command_id;
    this.executors.set(targetCommandId, async () => executor());

    try {
      await this.enqueueLocalDrain(params.campaignId);
    } finally {
      this.executors.delete(targetCommandId);
    }

    const finalRow = await this.inbox.getCommandById(this.db, targetCommandId);
    if (!finalRow) {
      throw new Error(`Command ${targetCommandId} disappeared after execution`);
    }
    if (finalRow.status === "COMPLETED") {
      return this.parseResult<T>(finalRow.result_json);
    }
    if (finalRow.status === "FAILED") {
      const msg =
        finalRow.error_message ?? `Command ${targetCommandId} failed`;
      if (msg.includes("invalid or expired lease")) {
        throw new LockConflictError(msg);
      }
      throw new Error(msg);
    }
    if (finalRow.status === "CLAIMED") {
      throw new LockConflictError(
        `Command ${targetCommandId} is being processed by another worker`,
      );
    }
    throw new Error(
      `Command ${targetCommandId} remained in status ${finalRow.status}`,
    );
  }

  public async recoverPendingCommands(
    fallbackExecutor: CommandExecutor<unknown>,
  ): Promise<number> {
    const nowIso = this.clock.now().toISOString();
    const campaignIds = await this.inbox.listCampaignsWithPendingCommands(
      this.db,
      nowIso,
    );
    let processedCount = 0;
    for (const campaignId of campaignIds) {
      processedCount += await this.drainCampaign(campaignId, fallbackExecutor);
    }
    return processedCount;
  }

  private enqueueLocalDrain(campaignId: string): Promise<void> {
    const previous = this.localQueues.get(campaignId) ?? Promise.resolve();
    const next = previous.then(
      () => this.drainCampaign(campaignId),
      () => this.drainCampaign(campaignId),
    );
    const tail = next.then(
      () => {
        if (this.localQueues.get(campaignId) === tail) {
          this.localQueues.delete(campaignId);
        }
      },
      () => {
        if (this.localQueues.get(campaignId) === tail) {
          this.localQueues.delete(campaignId);
        }
      },
    );
    this.localQueues.set(campaignId, tail);
    return next.then(() => undefined);
  }

  private async drainCampaign(
    campaignId: string,
    fallbackExecutor?: CommandExecutor<unknown>,
  ): Promise<number> {
    let processed = 0;
    while (true) {
      const nowMs = this.clock.nowMs();
      const nowIso = toUtcIso(nowMs);
      const leaseExpiresAt = toUtcIso(nowMs + this.leaseTtlMs);

      const claimed = await this.inbox.claimNextForCampaign(this.db, {
        campaignId,
        workerToken: this.workerToken,
        nowIso,
        leaseExpiresAt,
      });
      if (!claimed) {
        return processed;
      }

      const executor =
        this.executors.get(claimed.command.command_id) ?? fallbackExecutor;
      if (!executor) {
        const ageMs = nowMs - Date.parse(claimed.command.created_at);
        if (ageMs >= this.leaseTtlMs || claimed.command.attempt_count >= 2) {
          await this.db.transaction((tx) =>
            this.inbox.verifyFenceAndFail(tx, {
              commandId: claimed.command.command_id,
              campaignId,
              workerToken: this.workerToken,
              fencingToken: claimed.fencingToken,
              errorCode: "ORPHANED_COMMAND",
              errorMessage:
                "Command has no active executor after process restart",
              nowIso,
            }),
          );
          continue;
        }
        // Never leave a claimed command orphaned: release it so the campaign
        // queue can make progress (or another worker can pick it up).
        await this.db.transaction((tx) =>
          this.inbox.releaseClaim(tx, {
            commandId: claimed.command.command_id,
            workerToken: this.workerToken,
            nowIso,
          }),
        );
        return processed;
      }

      await this.executeClaimedCommand(
        campaignId,
        claimed.command,
        claimed.fencingToken,
        executor,
      );
      processed += 1;
    }
  }

  private async executeClaimedCommand(
    campaignId: string,
    command: CampaignCommandRow,
    fencingToken: number,
    executor: CommandExecutor<unknown>,
  ): Promise<void> {
    try {
      const result = await executor(command);
      const resultJson = JSON.stringify(result === undefined ? null : result);
      const completed = await this.db.transaction(async (tx) =>
        this.inbox.verifyFenceAndComplete(tx, {
          commandId: command.command_id,
          campaignId,
          workerToken: this.workerToken,
          fencingToken,
          resultJson,
          nowIso: this.clock.now().toISOString(),
        }),
      );
      if (!completed) {
        throw new Error(
          `Stale fencing token ${fencingToken} for command ${command.command_id}`,
        );
      }
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : String(error);
      const code =
        error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code
          : "COMMAND_FAILED";
      await this.db.transaction(async (tx) =>
        this.inbox.verifyFenceAndFail(tx, {
          commandId: command.command_id,
          campaignId,
          workerToken: this.workerToken,
          fencingToken,
          errorCode: code,
          errorMessage: message,
          nowIso: this.clock.now().toISOString(),
        }),
      );
    }
  }

  private parseResult<T>(resultJson: string | null): T {
    if (resultJson === null) {
      return JSON.parse("null");
    }
    return JSON.parse(resultJson);
  }
}
