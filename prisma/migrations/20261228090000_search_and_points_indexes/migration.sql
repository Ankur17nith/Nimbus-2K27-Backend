-- Search by any part of a name, address, roll number or event text without reading the whole table.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX "users_name_idx" ON "users" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "users_email_idx" ON "users" USING GIN ("email" gin_trgm_ops);
CREATE INDEX "student_profiles_roll_number_idx" ON "student_profiles" USING GIN ("roll_number" gin_trgm_ops);
CREATE INDEX "events_title_idx" ON "events" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "events_description_idx" ON "events" USING GIN ("description" gin_trgm_ops);
CREATE INDEX "events_venue_idx" ON "events" USING GIN ("venue" gin_trgm_ops);

-- Also serves every query that used the index on event_id alone.
CREATE INDEX "points_ledger_event_id_reason_idx" ON "points_ledger"("event_id", "reason");
DROP INDEX "points_ledger_event_id_idx";
