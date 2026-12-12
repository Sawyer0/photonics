-- The lease table holds any dial endpoint, not just a phone.
ALTER TABLE user_phone_dial_leases RENAME TO user_endpoint_dial_leases;
ALTER INDEX IF EXISTS idx_user_phone_dial_leases_campaign
  RENAME TO idx_user_endpoint_dial_leases_campaign;
