DO $$
DECLARE
  col_type TEXT;
BEGIN
  SELECT data_type
    INTO col_type
  FROM information_schema.columns
  WHERE table_schema = current_schema()
    AND table_name = 'checkin_rounds'
    AND column_name = 'created_at';

  IF col_type = 'timestamp without time zone' THEN
    ALTER TABLE checkin_rounds
      ALTER COLUMN created_at TYPE TEXT
      USING to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  ELSIF col_type = 'timestamp with time zone' THEN
    ALTER TABLE checkin_rounds
      ALTER COLUMN created_at TYPE TEXT
      USING to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  END IF;
END $$;
