BEGIN;

ALTER TABLE public.storage_jobs ADD COLUMN upload_session_id uuid;
ALTER TABLE public.storage_jobs
  ADD CONSTRAINT storage_jobs_upload_session_id_fkey FOREIGN KEY (upload_session_id)
  REFERENCES public.upload_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX storage_jobs_upload_session_id_idx ON public.storage_jobs(upload_session_id);

-- Different sessions can leave different orphan candidates at the same permanent key.
DROP INDEX public.storage_jobs_active_object_key;
CREATE UNIQUE INDEX storage_jobs_active_object_key
  ON public.storage_jobs (job_type, bucket, object_key, upload_session_id) NULLS NOT DISTINCT
  WHERE status IN ('PENDING', 'RUNNING');

-- Serialize independent drafts by version, including pending crash recovery.
CREATE UNIQUE INDEX upload_sessions_active_version_key
  ON public.upload_sessions(template_version_id) WHERE status IN ('OPEN', 'FINALIZING');

COMMIT;
