ALTER TABLE hitl_whisper_context
  ADD COLUMN IF NOT EXISTS sms_fallback BOOLEAN NOT NULL DEFAULT true;
