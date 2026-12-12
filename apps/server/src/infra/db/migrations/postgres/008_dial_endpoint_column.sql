-- The dial target can be a SIP URI, so the column is no longer a phone.
ALTER TABLE user_phone_dial_leases RENAME COLUMN user_phone TO user_endpoint;
ALTER TABLE hitl_whisper_context RENAME COLUMN user_phone TO user_endpoint;
