-- Point stored media URLs at R2. Run in the Supabase SQL Editor AFTER
-- scripts/migrate-media-to-r2.mjs has copied everything (docs/r2-media.md).
--
-- Edit the two values below. It rewrites every text / JSON column in the
-- public schema (messages, templates, flow and automation configs, ...).
-- It runs as one transaction: all rows change or none do. Re-running is
-- harmless. To undo, swap old_base and new_base and run again (only
-- while the files still exist in Supabase).
DO $$
DECLARE
  old_base TEXT := 'https://YOUR-PROJECT.supabase.co/storage/v1/object/public/';
  new_base TEXT := 'https://media.example.com/';
  col RECORD;
  bucket TEXT;
  changed BIGINT;
BEGIN
  IF old_base LIKE '%YOUR-PROJECT%' OR new_base LIKE '%example.com%' THEN
    RAISE EXCEPTION 'Edit old_base and new_base first';
  END IF;
  IF right(old_base, 1) <> '/' OR right(new_base, 1) <> '/' THEN
    RAISE EXCEPTION 'Both URLs must end with /';
  END IF;

  FOR col IN
    SELECT c.table_name, c.column_name, c.udt_name
    FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public'
      AND t.table_type = 'BASE TABLE'
      AND c.is_generated = 'NEVER'
      AND c.udt_name IN ('text', 'varchar', 'json', 'jsonb')
  LOOP
    FOREACH bucket IN ARRAY ARRAY['chat-media/', 'flow-media/'] LOOP
      EXECUTE format(
        'UPDATE public.%I SET %I = replace(%I::text, $1, $2)::%s WHERE strpos(%I::text, $1) > 0',
        col.table_name, col.column_name, col.column_name, col.udt_name, col.column_name
      ) USING old_base || bucket, new_base || bucket;
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF changed > 0 THEN
        RAISE NOTICE '%.%: % rows', col.table_name, col.column_name, changed;
      END IF;
    END LOOP;
  END LOOP;
END $$;
