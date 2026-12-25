DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'checkin_rounds'
      AND column_name = 'created_at'
      AND data_type <> 'text'
  ) THEN
    ALTER TABLE checkin_rounds
      ALTER COLUMN created_at TYPE TEXT
      USING to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  END IF;
END $$;
