import type { DeskFollowupItem, DeskFollowupStatus } from '@swarm-voice/contracts';
import { toUtcIso } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';

interface CallbackTimerQueryRow extends Record<string, unknown> {
  readonly timer_id: string;
  readonly campaign_id: string;
  readonly target_call_id: string | null;
  readonly payload_json: string;
  readonly fire_at: string;
  readonly status: string;
  readonly created_at: string;
  readonly target_name: string | null;
  readonly target_phone: string | null;
  readonly driver_id: string | null;
  readonly driver_name: string | null;
  readonly driver_phone: string | null;
  readonly load_id: string | null;
}

interface VoicemailMessageQueryRow extends Record<string, unknown> {
  readonly id: string;
  readonly body: string;
  readonly created_at: string;
  readonly call_id: string;
  readonly load_id: string | null;
  readonly driver_id: string | null;
  readonly driver_name: string | null;
  readonly driver_phone: string | null;
  readonly target_phone: string | null;
  readonly campaign_id: string | null;
}

interface VoicemailEventQueryRow extends Record<string, unknown> {
  readonly event_id: number;
  readonly campaign_id: string;
  readonly payload_json: string;
  readonly occurred_at: string;
}

function mapTimerStatus(raw: string): DeskFollowupStatus {
  if (raw === 'FIRED') return 'COMPLETED';
  if (raw === 'CANCELLED') return 'CANCELLED';
  return 'PENDING';
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed));
    }
  } catch {
    // Ignore malformed JSON payloads and fall back to defaults.
  }
  return {};
}

function readStringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizeIso(raw: string): string {
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? '1970-01-01T00:00:00.000Z' : toUtcIso(ms);
}

function formatCallbackSummary(reason: string | null): string {
  if (reason === null) return 'Scheduled callback';
  if (reason === 'CALL_DROPPED') return 'No answer or dropped call — automatic retry';
  if (reason === 'VOICEMAIL_LEFT') return 'Voicemail detected — scheduled retry';
  return reason;
}

export interface DeskFollowupsServiceDeps {
  readonly db: DbClient;
}

export class DeskFollowupsService {
  private readonly db: DbClient;

  public constructor(deps: DeskFollowupsServiceDeps) {
    this.db = deps.db;
  }

  public async listFollowups(): Promise<{
    readonly callbacks: readonly DeskFollowupItem[];
    readonly voicemails: readonly DeskFollowupItem[];
  }> {
    return this.db.transaction(async (tx) => {
      const callbackRows = await tx.query<CallbackTimerQueryRow>(
        `SELECT
           t.timer_id,
           t.campaign_id,
           t.target_call_id,
           t.payload_json,
           t.fire_at,
           t.status,
           t.created_at,
           cp.target_name,
           cp.target_phone,
           d.id AS driver_id,
           d.display_name AS driver_name,
           d.phone_e164 AS driver_phone,
           d.load_id
         FROM scheduled_timers t
         LEFT JOIN call_checkpoints cp ON cp.target_call_id = t.target_call_id
         LEFT JOIN drivers d ON ('target_' || d.id) = cp.target_id
         WHERE t.timer_type = 'CALLBACK'
         ORDER BY
           CASE WHEN t.status IN ('PENDING', 'CLAIMED') THEN 0 ELSE 1 END ASC,
           t.fire_at DESC
         LIMIT 50`,
      );

      const callbacks: DeskFollowupItem[] = callbackRows.map((row) => {
        const payload = parseJsonRecord(row.payload_json);
        const reason = readStringField(payload, 'reason');
        const driverName = row.driver_name ?? row.target_name ?? row.target_call_id ?? 'Driver';
        const phone = row.driver_phone ?? row.target_phone ?? 'Unknown';
        return {
          id: row.timer_id,
          kind: 'callback',
          driver_id: row.driver_id,
          driver_name: driverName,
          phone_e164: phone,
          load_id: row.load_id,
          campaign_id: row.campaign_id,
          target_call_id: row.target_call_id,
          status: mapTimerStatus(row.status),
          scheduled_at: normalizeIso(row.fire_at),
          occurred_at: normalizeIso(row.created_at),
          summary: formatCallbackSummary(reason),
        };
      });

      const voicemailMsgRows = await tx.query<VoicemailMessageQueryRow>(
        `SELECT
           m.id,
           m.body,
           m.created_at,
           q.call_id,
           q.load_id,
           q.driver_id,
           d.display_name AS driver_name,
           d.phone_e164 AS driver_phone,
           cp.target_phone,
           cp.campaign_id
         FROM desk_messages m
         INNER JOIN escalation_queue q ON q.id = m.queue_item_id
         LEFT JOIN drivers d ON d.id = q.driver_id
         LEFT JOIN call_checkpoints cp ON cp.target_call_id = q.call_id
         WHERE m.author = 'AGENT'
           AND (LOWER(m.body) LIKE '%voicemail%' OR LOWER(m.body) LIKE '%sms%')
         ORDER BY m.created_at DESC
         LIMIT 50`,
      );

      const voicemails: DeskFollowupItem[] = voicemailMsgRows.map((row) => ({
        id: row.id,
        kind: 'voicemail',
        driver_id: row.driver_id,
        driver_name: row.driver_name ?? row.load_id ?? row.call_id,
        phone_e164: row.driver_phone ?? row.target_phone ?? 'Unknown',
        load_id: row.load_id,
        campaign_id: row.campaign_id ?? 'desk',
        target_call_id: row.call_id,
        status: 'COMPLETED',
        scheduled_at: null,
        occurred_at: normalizeIso(row.created_at),
        summary: row.body,
      }));

      const voicemailEventRows = await tx.query<VoicemailEventQueryRow>(
        `SELECT event_id, campaign_id, payload_json, occurred_at
         FROM campaign_events
         WHERE event_type = 'CALLBACK_SCHEDULED'
           AND payload_json LIKE '%VOICEMAIL_LEFT%'
         ORDER BY occurred_at DESC
         LIMIT 25`,
      );

      const seenTargetCallIds = new Set(
        voicemails.map((item) => item.target_call_id).filter((id): id is string => id !== null),
      );

      for (const row of voicemailEventRows) {
        const payload = parseJsonRecord(row.payload_json);
        const targetCallId = readStringField(payload, 'target_call_id');
        if (targetCallId !== null && seenTargetCallIds.has(targetCallId)) {
          continue;
        }
        const matchedCb = callbackRows.find((cb) => cb.target_call_id === targetCallId);
        voicemails.push({
          id: `vm_evt_${row.event_id}`,
          kind: 'voicemail',
          driver_id: matchedCb?.driver_id ?? null,
          driver_name:
            matchedCb?.driver_name ?? matchedCb?.target_name ?? targetCallId ?? 'Driver',
          phone_e164: matchedCb?.driver_phone ?? matchedCb?.target_phone ?? 'Unknown',
          load_id: matchedCb?.load_id ?? null,
          campaign_id: row.campaign_id,
          target_call_id: targetCallId,
          status: 'COMPLETED',
          scheduled_at: null,
          occurred_at: normalizeIso(row.occurred_at),
          summary: 'Voicemail reached during check-in round',
        });
      }

      return { callbacks, voicemails };
    });
  }

  public async cancelCallback(timerId: string): Promise<{
    readonly id: string;
    readonly cancelled: boolean;
  }> {
    return this.db.transaction(async (tx) => {
      const res = await tx.execute(
        `UPDATE scheduled_timers
         SET status = 'CANCELLED',
             claimed_at = NULL,
             claim_token = NULL,
             claim_expires_at = NULL
         WHERE timer_id = $1
           AND timer_type = 'CALLBACK'
           AND status IN ('PENDING', 'CLAIMED')`,
        [timerId],
      );
      return { id: timerId, cancelled: res.rowCount > 0 };
    });
  }
}
