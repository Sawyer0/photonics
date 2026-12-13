import { randomUUID } from "node:crypto";
import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import { InvalidTransitionError, PolicyViolationError } from "../../infra/errors.js";
import type {
  DeskMessageRecord,
  DeskMessageRepo,
} from "../../infra/db/repositories/desk-message.repo.js";
import type { EscalationQueueRepo } from "../../infra/db/repositories/escalation-queue.repo.js";
import type { Logger } from "../../infra/logger.js";

export type DeskRelayOutcome =
  | "DELIVERED"
  | "FAILED"
  | "NO_DRIVER"
  | "NOT_CONFIGURED";

/** How a dispatcher ruling reaches the driver. The agent owns the relay. */
export interface DeskReplyRelay {
  relay(input: {
    readonly queueItemId: string;
    readonly callId: string;
    readonly driverId: string | null;
    readonly body: string;
  }): Promise<DeskRelayOutcome>;
}

export interface DeskThreadServiceDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly queueRepo: EscalationQueueRepo;
  readonly messageRepo: DeskMessageRepo;
  readonly logger: Logger;
  readonly relay?: DeskReplyRelay;
}

const CREDENTIAL_PATTERN =
  /(api[_-]?key|auth[_-]?token|access[_-]?token|secret|password|bearer)\s*[:=]\s*\S+/iu;

/**
 * The thread is a decision record: agent context and dispatcher rulings. It
 * refuses credential-shaped text and never stores a call transcript.
 */
export function assertThreadBody(body: string): string {
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    throw new PolicyViolationError("Desk message must not be empty");
  }
  if (CREDENTIAL_PATTERN.test(trimmed)) {
    throw new PolicyViolationError(
      "Desk thread holds decisions only; remove credentials",
    );
  }
  return trimmed;
}

export class DeskThreadService {
  private readonly deps: DeskThreadServiceDeps;

  public constructor(deps: DeskThreadServiceDeps) {
    this.deps = deps;
  }

  public async listThread(
    itemId: string,
  ): Promise<readonly DeskMessageRecord[]> {
    return this.deps.db.transaction(async (tx) => {
      const item = await this.deps.queueRepo.findById(tx, itemId);
      if (item === null) {
        throw new InvalidTransitionError("Queue item not found", {
          item_id: itemId,
        });
      }
      return this.deps.messageRepo.listByItem(tx, itemId);
    });
  }

  public async postAgentContext(
    itemId: string,
    body: string,
  ): Promise<DeskMessageRecord> {
    return this.append(itemId, "AGENT", body);
  }

  /** Appends the ruling, relays it to the driver, records the outcome. */
  public async postDispatcherReply(
    itemId: string,
    body: string,
  ): Promise<DeskMessageRecord> {
    const message = await this.append(itemId, "DISPATCHER", body);
    const item = await this.deps.db.transaction((tx) =>
      this.deps.queueRepo.findById(tx, itemId),
    );
    const outcome = await this.relay(itemId, item, message.body);
    await this.deps.db.transaction((tx) =>
      this.deps.messageRepo.setRelayOutcome(tx, {
        messageId: message.id,
        outcome,
      }),
    );
    this.deps.logger.info(
      { event: "desk_reply_relayed", item_id: itemId, outcome },
      "Relayed a dispatcher ruling to the driver",
    );
    return { ...message, relay_outcome: outcome };
  }

  private async relay(
    itemId: string,
    item: { readonly call_id: string; readonly driver_id: string | null } | null,
    body: string,
  ): Promise<DeskRelayOutcome> {
    const relay = this.deps.relay;
    if (relay === undefined || item === null) {
      return "NOT_CONFIGURED";
    }
    try {
      return await relay.relay({
        queueItemId: itemId,
        callId: item.call_id,
        driverId: item.driver_id,
        body,
      });
    } catch (err: unknown) {
      this.deps.logger.warn(
        { event: "desk_reply_relay_failed", item_id: itemId, err },
        "Dispatcher ruling could not be relayed",
      );
      return "FAILED";
    }
  }

  private async append(
    itemId: string,
    author: "AGENT" | "DISPATCHER",
    body: string,
  ): Promise<DeskMessageRecord> {
    const safeBody = assertThreadBody(body);
    const id = `dmsg_${randomUUID()}`;
    const nowIso = this.deps.clock.now().toISOString();
    return this.deps.db.transaction(async (tx) => {
      const item = await this.deps.queueRepo.findById(tx, itemId);
      if (item === null) {
        throw new InvalidTransitionError("Queue item not found", {
          item_id: itemId,
        });
      }
      if (item.state === "CLOSED") {
        throw new InvalidTransitionError("Cannot post to a closed desk item", {
          item_id: itemId,
        });
      }
      await this.deps.messageRepo.append(tx, {
        id,
        queueItemId: itemId,
        author,
        body: safeBody,
        nowIso,
      });
      const rows = await this.deps.messageRepo.listByItem(tx, itemId);
      const created = rows.find((row) => row.id === id);
      if (created === undefined) {
        throw new InvalidTransitionError("Desk message vanished after append");
      }
      return created;
    });
  }
}
