import pino from "pino";

export type Logger = pino.Logger;

const REDACT_PATHS: string[] = [
  "SWARM_API_KEY",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_API_SECRET",
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "*.SWARM_API_KEY",
  "*.TWILIO_AUTH_TOKEN",
  "*.TWILIO_API_SECRET",
  "*.GEMINI_API_KEY",
  "*.OPENAI_API_KEY",
  "*.authorization",
  "*.Authorization",
  "headers.authorization",
  "headers.x-twilio-signature",
];

export function createLogger(level: string = "info"): Logger {
  return pino({
    level,
    redact: {
      paths: REDACT_PATHS,
      censor: "[REDACTED]",
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
