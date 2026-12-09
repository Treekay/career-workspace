-- Retain append-only application history. Only backed-up screening-only rows
-- may leave Track; the snapshot keeps their original IDs and associations.
DROP TRIGGER IF EXISTS application_events_no_delete;
--> statement-breakpoint
CREATE TRIGGER application_events_no_delete BEFORE DELETE ON application_events
WHEN OLD.stage NOT IN ('SAVED', 'PREPARING')
 OR EXISTS (SELECT 1 FROM application_events e WHERE e.application_id = OLD.application_id AND e.stage NOT IN ('SAVED', 'PREPARING'))
 OR NOT EXISTS (
 SELECT 1 FROM applications a JOIN workspace_metadata m
 ON m.key = 'easyseek-screening:' || a.source || ':' || a.source_job_id
 WHERE a.id = OLD.application_id AND a.applied_at IS NULL AND a.stage IN ('SAVED', 'PREPARING')
 AND json_extract(m.value, '$.mark') IN ('SKIP', 'NONE')
 AND json_extract(m.value, '$.snapshot.application.id') = a.id
 AND json_array_length(json_extract(m.value, '$.snapshot.events')) > 0
 )
BEGIN SELECT RAISE(ABORT, 'Application history is append-only'); END;
