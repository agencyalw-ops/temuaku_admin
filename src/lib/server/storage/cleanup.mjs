import { buckets } from "./config.mjs";
import { StorageError } from "./objects.mjs";
import { discardUploadSession } from "./session-records.mjs";
import { checksum } from "./verify.mjs";

async function refersToObject(db, job) {
  const { rows: [result] } = await db.query(
    `SELECT EXISTS (
      SELECT 1 FROM public.template_images WHERE bucket=$1 AND object_key=$2
      UNION ALL SELECT 1 FROM public.template_assets WHERE bucket=$1 AND object_key=$2
      UNION ALL SELECT 1 FROM public.template_sections WHERE $1='template-files' AND html_key=$2
      UNION ALL SELECT 1 FROM public.template_versions WHERE $1='template-files' AND (css_key=$2 OR manifest_key=$2)
    ) AS in_use`, [job.bucket, job.object_key],
  );
  return result.in_use;
}

async function processDeletion(db, storage, job, limits) {
  if (job.job_type === "DELETE_STAGE" && job.bucket === buckets.staging &&
      job.object_key.startsWith(job.upload_session_id + "/")) {
    const current = job.plan.find(item => item.stagingKey === job.object_key);
    if (current && ["OPEN", "FINALIZING"].includes(job.session_status)) return false;
    await storage.deleteObject(job.bucket, job.object_key);
    return true;
  }

  if (job.job_type !== "DELETE_ORPHAN" || ![buckets.files, buckets.images].includes(job.bucket)) {
    throw new StorageError("INVALID_CLEANUP_JOB", "Jenis cleanup tidak didukung.");
  }

  const expected = job.plan.find(item => item.bucket === job.bucket && item.key === job.object_key)?.checksum;
  if (!expected || await refersToObject(db, job)) return true;

  const { rows: [active] } = await db.query(
    `SELECT 1 FROM public.upload_sessions
     WHERE template_version_id=$1 AND status IN ('OPEN','FINALIZING')
       AND planned_objects @> jsonb_build_array(jsonb_build_object('bucket',$2::text,'key',$3::text))`,
    [job.version_id, job.bucket, job.object_key],
  );
  if (active) return false;

  try {
    const object = await storage.downloadObject(job.bucket, job.object_key, limits.maxFileBytes);
    if (checksum(object.bytes) === expected) await storage.deleteObject(job.bucket, job.object_key);
  } catch (error) {
    if (error.code !== "OBJECT_MISSING") throw error;
  }
  return true;
}

async function finishJob(db, job, error) {
  if (!error) {
    await db.query("UPDATE public.storage_jobs SET status='COMPLETED', completed_at=now(), last_error=NULL, updated_at=now() WHERE id=$1", [job.id]);
    return;
  }
  const attempts = job.retry_count + 1;
  await db.query(
    `UPDATE public.storage_jobs SET status=$2, retry_count=$3,
     next_attempt_at=now()+make_interval(mins => $4::integer), last_error=$5, updated_at=now() WHERE id=$1`,
    [job.id, attempts >= 8 ? "FAILED" : "PENDING", attempts, 2 ** attempts, error.code],
  );
}

export function createStorageCleanup({ transact, storage, limits }) {
  return {
    // Purged invitations queue their media. The object is deleted only when no invitation_media row still points to it.
    cleanupInvitationMedia() {
      return transact(async db => {
        const { rows: [job] } = await db.query(
          `SELECT * FROM public.storage_jobs WHERE job_type='DELETE_INVITATION_MEDIA' AND status='PENDING' AND next_attempt_at <= now()
           ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        );
        if (!job) return false;
        try {
          if (job.bucket !== buckets.media) throw new StorageError("INVALID_CLEANUP_JOB", "Jenis cleanup tidak didukung.");
          const { rows: [reference] } = await db.query(
            "SELECT EXISTS (SELECT 1 FROM public.invitation_media WHERE bucket=$1 AND object_key=$2) AS in_use", [job.bucket, job.object_key],
          );
          if (!reference.in_use) await storage.deleteObject(job.bucket, job.object_key);
          await finishJob(db, job);
        } catch (error) {
          if (!(error instanceof StorageError)) throw error;
          await finishJob(db, job, error);
        }
        return true;
      });
    },

    expireOneSession() {
      return transact(async db => {
        const { rows: [candidate] } = await db.query(
          `SELECT s.id FROM public.upload_sessions s
           JOIN public.template_versions v ON v.id=s.template_version_id
           WHERE s.status IN ('OPEN','FINALIZING') AND s.expires_at <= now()
           ORDER BY s.expires_at, s.id LIMIT 1 FOR UPDATE OF v SKIP LOCKED`,
        );
        if (!candidate) return false;
        const { rows: [session] } = await db.query(
          `SELECT * FROM public.upload_sessions WHERE id=$1
           AND status IN ('OPEN','FINALIZING') AND expires_at <= now() FOR UPDATE`, [candidate.id],
        );
        if (!session) return false;
        await discardUploadSession(db, session, "EXPIRED");
        return true;
      });
    },

    cleanupStagingFiles() {
      return transact(async db => {
        const { rows: [candidate] } = await db.query(
          `SELECT j.id FROM public.storage_jobs j
           JOIN public.upload_sessions s ON s.id=j.upload_session_id
           JOIN public.template_versions v ON v.id=s.template_version_id
           WHERE j.status='PENDING' AND j.next_attempt_at <= now()
           ORDER BY j.next_attempt_at, j.id LIMIT 1 FOR UPDATE OF v SKIP LOCKED`,
        );
        if (!candidate) return false;

        const { rows: [job] } = await db.query(
          `SELECT j.*, s.template_version_id AS version_id, s.status AS session_status, s.planned_objects AS plan
           FROM public.storage_jobs j JOIN public.upload_sessions s ON s.id=j.upload_session_id
           WHERE j.id=$1 AND j.status='PENDING' AND j.next_attempt_at <= now() FOR UPDATE OF j`,
          [candidate.id],
        );
        if (!job) return false;
        await db.query("UPDATE public.storage_jobs SET status='RUNNING', updated_at=now() WHERE id=$1", [job.id]);
        try {
          const done = await processDeletion(db, storage, job, limits);
          if (done) {
            await db.query(
              "UPDATE public.storage_jobs SET status='COMPLETED', completed_at=now(), last_error=NULL, updated_at=now() WHERE id=$1", [job.id],
            );
          } else {
            await db.query(
              "UPDATE public.storage_jobs SET status='PENDING', next_attempt_at=now()+interval '5 minutes', updated_at=now() WHERE id=$1", [job.id],
            );
          }
        } catch (error) {
          if (!(error instanceof StorageError)) throw error;
          const attempts = job.retry_count + 1;
          await db.query(
            `UPDATE public.storage_jobs SET status=$2, retry_count=$3,
             next_attempt_at=now()+make_interval(mins => $4::integer), last_error=$5, updated_at=now() WHERE id=$1`,
            [job.id, attempts >= 8 ? "FAILED" : "PENDING", attempts, 2 ** attempts, error.code],
          );
        }
        return true;
      });
    },
  };
}
