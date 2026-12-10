import type { ExtractField, ValueFormat } from "@swarm-voice/contracts";
import { toUtcIso } from "../../infra/clock.js";

export interface NormalizedValue {
  readonly value: unknown;
  readonly ambiguous: boolean;
  readonly caveat?: string;
}

const CURRENCY_RATE_PATTERN = /(?:\/|per\s+)(?:hr|hour|month|mo|year|yr|week|day)\b/iu;

function normalizeCurrency(value: unknown): NormalizedValue {
  if (typeof value === "number" && Number.isFinite(value)) {
    return { value, ambiguous: false };
  }
  if (typeof value !== "string") {
    return { value, ambiguous: true, caveat: "Unreadable currency value" };
  }
  const trimmed = value.trim();
  if (CURRENCY_RATE_PATTERN.test(trimmed)) {
    return {
      value,
      ambiguous: true,
      caveat: "Currency value looks like a rate, not a flat total",
    };
  }
  const cleaned = trimmed.replace(/usd|dollars?|\$/giu, "").replace(/,/gu, "").trim();
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed)) {
    return { value, ambiguous: true, caveat: "Unreadable currency value" };
  }
  return { value: parsed, ambiguous: false };
}

function normalizeNumber(value: unknown): NormalizedValue {
  if (typeof value === "number" && Number.isFinite(value)) {
    return { value, ambiguous: false };
  }
  if (typeof value !== "string") {
    return { value, ambiguous: true, caveat: "Unreadable numeric value" };
  }
  const parsed = Number.parseFloat(value.replace(/,/gu, "").trim());
  if (!Number.isFinite(parsed)) {
    return { value, ambiguous: true, caveat: "Unreadable numeric value" };
  }
  return { value: parsed, ambiguous: false };
}

function normalizeDurationMinutes(value: unknown): NormalizedValue {
  if (typeof value === "number" && Number.isFinite(value)) {
    return { value, ambiguous: false };
  }
  if (typeof value !== "string") {
    return { value, ambiguous: true, caveat: "Unreadable duration value" };
  }
  const text = value.trim().toLowerCase();
  const hoursMatch = /(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)/u.exec(text);
  const minutesMatch = /(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)/u.exec(text);
  if (hoursMatch === null && minutesMatch === null) {
    const bare = Number.parseFloat(text);
    return Number.isFinite(bare)
      ? { value: bare, ambiguous: false }
      : { value, ambiguous: true, caveat: "Unreadable duration value" };
  }
  const hours = hoursMatch === null ? 0 : Number.parseFloat(hoursMatch[1] ?? "0");
  const minutes = minutesMatch === null ? 0 : Number.parseFloat(minutesMatch[1] ?? "0");
  return { value: hours * 60 + minutes, ambiguous: false };
}

function normalizeTime24h(value: unknown): NormalizedValue {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 1440) {
    return { value, ambiguous: false };
  }
  if (typeof value !== "string") {
    return { value, ambiguous: true, caveat: "Unreadable time value" };
  }
  const text = value.trim().toLowerCase();
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/u.exec(text);
  if (match === null) {
    return { value, ambiguous: true, caveat: "Unreadable time value" };
  }
  const hour = Number.parseInt(match[1] ?? "", 10);
  const minute = match[2] === undefined ? 0 : Number.parseInt(match[2], 10);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || minute > 59) {
    return { value, ambiguous: true, caveat: "Unreadable time value" };
  }
  // Clock times compare as minutes after midnight, matching the unit note.
  return { value: hour * 60 + minute, ambiguous: false };
}

function normalizeIsoDatetime(value: unknown): NormalizedValue {
  if (typeof value !== "string") {
    return { value, ambiguous: true, caveat: "Unreadable datetime value" };
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    return { value, ambiguous: true, caveat: "Unreadable datetime value" };
  }
  return { value: toUtcIso(ms), ambiguous: false };
}

function normalizeBoolean(value: unknown): NormalizedValue {
  if (typeof value === "boolean") {
    return { value, ambiguous: false };
  }
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "yes", "y", "1"].includes(text)) { return { value: true, ambiguous: false }; }
    if (["false", "no", "n", "0"].includes(text)) { return { value: false, ambiguous: false }; }
  }
  return { value, ambiguous: true, caveat: "Unreadable boolean value" };
}

function normalizeString(value: unknown): NormalizedValue {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0
      ? { value: trimmed, ambiguous: false }
      : { value, ambiguous: true, caveat: "Empty string value" };
  }
  return { value, ambiguous: false };
}

export function normalizeValue(
  value: unknown,
  format: ValueFormat | undefined,
): NormalizedValue {
  if (value === null || value === undefined) {
    return { value, ambiguous: true, caveat: "Missing value" };
  }
  switch (format) {
    case "currency_usd": return normalizeCurrency(value);
    case "number": return normalizeNumber(value);
    case "duration_min": return normalizeDurationMinutes(value);
    case "time_24h": return normalizeTime24h(value);
    case "iso_datetime": return normalizeIsoDatetime(value);
    case "boolean": return normalizeBoolean(value);
    case "string":
    case undefined:
      return normalizeString(value);
  }
}

export interface NormalizedFacts {
  readonly facts: Readonly<Record<string, unknown>>;
  readonly caveats: readonly string[];
  readonly presentKeys: ReadonlySet<string>;
}

export function normalizeFacts(
  facts: Readonly<Record<string, unknown>>,
  extractFields: readonly ExtractField[],
): NormalizedFacts {
  if (extractFields.length === 0) {
    const presentKeys = new Set(
      Object.entries(facts)
        .filter(([, value]) => value !== null && value !== undefined)
        .map(([key]) => key),
    );
    return { facts, caveats: [], presentKeys };
  }
  const normalized: Record<string, unknown> = { ...facts };
  const caveats: string[] = [];
  const presentKeys = new Set<string>();
  for (const field of extractFields) {
    const raw = facts[field.key];
    if (raw === undefined || raw === null) {
      continue;
    }
    const result = normalizeValue(raw, field.value_format);
    if (result.ambiguous) {
      delete normalized[field.key];
      if (result.caveat !== undefined) {
        caveats.push(`${field.key}: ${result.caveat}`);
      }
      continue;
    }
    normalized[field.key] = result.value;
    presentKeys.add(field.key);
  }
  return { facts: normalized, caveats, presentKeys };
}
