import { z } from "zod";
import { ConfigError } from "./infra/errors.js";

const EnvSchema = z.object({
  SWARM_API_KEY: z.string().min(1, "SWARM_API_KEY is required"),
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DB_DIALECT: z.enum(["sqlite", "postgres"]).default("sqlite"),
  DATABASE_URL: z.string().optional(),
  SQLITE_PATH: z.string().default("./data/swarm-voice.db"),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3001"),
  CONFERENCE_HOLD_MUSIC_URL: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  TWILIO_NUMBER_POOL: z.string().optional(),
  TWILIO_TWIML_APP_SID: z.string().optional(),
  TWILIO_API_KEY: z.string().optional(),
  TWILIO_API_SECRET: z.string().optional(),
  TWILIO_CONVERSATION_CONFIG_ID: z.string().optional(),
  TWILIO_STUDIO_HANDOFF_FLOW_SID: z.string().optional(),
  TWILIO_VOICE_PUBLIC_DOMAIN: z.string().optional(),
  HANDOFF_MODE: z.enum(["studio", "tac"]).default("studio"),
  HANDOFF_STALE_AFTER_SEC: z.coerce.number().int().positive().default(600),
  TWILIO_SIP_TRUNK_SID: z.string().optional(),
  TWILIO_SIP_ORIGINATION_URI: z.string().optional(),
  LLM_PROVIDER: z.enum(["gemini", "openai", "mock"]).default("mock"),
  LLM_MODEL: z.string().min(1).optional(),
  OPENAI_BASE_URL: z.string().url().optional(),
  GEMINI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  LOCK_LEASE_SEC: z.coerce.number().int().positive().default(45),
  HITL_RING_TIMEOUT_SEC: z.coerce.number().int().positive().default(14),
  MAX_CALL_ATTEMPTS: z.coerce.number().int().positive().default(3),
  RETRY_BASE_SEC: z.coerce.number().int().positive().default(60),
  CALLING_WINDOW_START_HOUR: z.coerce.number().int().min(0).max(23).default(8),
  CALLING_WINDOW_END_HOUR: z.coerce.number().int().min(1).max(24).default(21),
  POLICY_ALLOWLIST_NUMBERS: z.string().optional(),
  NEAR_MISS_SMS_APPROVAL_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  DEMO_SIMULATOR_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  OUTBOUND_SMS_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  MEDIA_STREAMS_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  STT_PROVIDER: z.enum(["deepgram"]).default("deepgram"),
  TTS_PROVIDER: z.enum(["deepgram"]).default("deepgram"),
  STT_API_KEY: z.string().optional(),
  TTS_API_KEY: z.string().optional(),
  VAD_MIN_SPEECH_MS: z.coerce.number().int().positive().default(250),
  VAD_END_SILENCE_MS: z.coerce.number().int().positive().default(700),
  FILLER_MAX_MS: z.coerce.number().int().positive().default(1200),
});

const E164_PATTERN = /^\+[1-9]\d{1,14}$/;

export type ServerConfig = Readonly<z.infer<typeof EnvSchema>> & {
  readonly twilioNumberPoolList: readonly string[];
  readonly policyAllowlistNumbers: readonly string[];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new ConfigError(`Invalid server configuration: ${issues}`);
  }
  const data = parsed.data;
  if (data.DB_DIALECT === "postgres" && !data.DATABASE_URL) {
    throw new ConfigError("DATABASE_URL is required when DB_DIALECT=postgres");
  }
  const pool = data.TWILIO_NUMBER_POOL
    ? data.TWILIO_NUMBER_POOL.split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [];
  const policyAllowlistNumbers = data.POLICY_ALLOWLIST_NUMBERS
    ? data.POLICY_ALLOWLIST_NUMBERS.split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [];
  for (const num of pool) {
    if (!E164_PATTERN.test(num)) {
      throw new ConfigError(
        'Invalid server configuration: TWILIO_NUMBER_POOL contains ' +
          `invalid E.164 number "${num}"`,
      );
    }
  }
  for (const num of policyAllowlistNumbers) {
    if (!E164_PATTERN.test(num)) {
      throw new ConfigError(
        'Invalid server configuration: POLICY_ALLOWLIST_NUMBERS contains ' +
          `invalid E.164 number "${num}"`,
      );
    }
  }
  return {
    ...data,
    twilioNumberPoolList: pool,
    policyAllowlistNumbers,
  };
}

/** True when Media Streams is enabled and both speech providers are keyed. */
export function isMediaStreamsConfigured(config: ServerConfig): boolean {
  return (
    config.MEDIA_STREAMS_ENABLED &&
    config.STT_API_KEY !== undefined &&
    config.TTS_API_KEY !== undefined
  );
}
