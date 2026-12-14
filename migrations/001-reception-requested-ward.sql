ALTER TABLE reception_queue ADD COLUMN IF NOT EXISTS requested_ward_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'reception_queue'::regclass AND conname = 'fk_reception_queue_requested_ward'
  ) THEN
    ALTER TABLE reception_queue ADD CONSTRAINT fk_reception_queue_requested_ward
      FOREIGN KEY (hospital_id, requested_ward_id) REFERENCES wards (hospital_id, id) ON DELETE RESTRICT;
  END IF;
END $$;
