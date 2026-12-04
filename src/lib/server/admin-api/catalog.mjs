import { createHash } from "node:crypto";
import { discardUploadSession } from "../storage/session-records.mjs";
import { ApiError } from "./http.mjs";
import { audit, camelRow, expectRow, lockCollection, pageQuery, patchRow, publicVersion, revision, templateById } from "./db.mjs";

const categoryFields = {name:"name",slug:"slug",description:"description",isActive:"is_active",sortOrder:"sort_order"};
const bundleFields = {
  name:"name",slug:"slug",description:"description",price:"price",durationDays:"duration_days",activationWindowDays:"activation_window_days",
  maxPhotos:"max_photos",maxMusicSize:"max_music_size",extensionPrice:"extension_price",extensionEnabled:"extension_enabled",
  features:"features",isActive:"is_active",
};

const offerColumns = `x.id,x.name,x.slug,x.description,x.price::text,x.duration_days,x.activation_window_days,x.max_photos,
  x.max_music_size::text,x.extension_price::text,x.extension_enabled,x.features,x.is_active,x.created_at,x.updated_at`;

function bundleView(row) {
  return camelRow({
    ...row, price: String(row.price), max_music_size: String(row.max_music_size),
    extension_price: row.extension_price === null ? null : String(row.extension_price),
  });
}

function slugFor(name) {
  const ascii = name.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"");
  return ascii.slice(0,80).replace(/-+$/g,"") || "template-" + createHash("sha256").update(name).digest("hex").slice(0,10);
}

export async function setTemplateBundles(db, templateId, items) {
  if (items.length) {
    const { rows } = await db.query("SELECT id FROM public.bundles WHERE is_active AND id=ANY($1::uuid[]) ORDER BY id FOR SHARE",
      [items.map(item => item.bundleId)]);
    if (rows.length !== items.length) throw new ApiError(422, "BUNDLE_UNAVAILABLE", "Pilih paket aktif.");
  }
  await db.query("UPDATE public.template_bundles SET is_active=false,updated_at=clock_timestamp() WHERE template_id=$1 AND is_active", [templateId]);
  for (const entry of items) {
    await db.query(
      `INSERT INTO public.template_bundles (template_id,bundle_id,price_override) VALUES ($1,$2,$3)
       ON CONFLICT(template_id,bundle_id) DO UPDATE SET price_override=EXCLUDED.price_override,is_active=true,updated_at=clock_timestamp()`,
      [templateId, entry.bundleId, entry.priceOverride],
    );
  }
}

export function createCatalogApi({ secured, drafts, storage }) {
  async function getCollection(db) {
    const { rows: [state] } = await db.query("SELECT active FROM public.featured_collection_state WHERE singleton");
    const { rows } = await db.query(
      `SELECT f.position,t.id,t.name,t.slug,t.status,t.current_version_id,
         i.object_key AS thumbnail_key
       FROM public.featured_collection f JOIN public.templates t ON t.id=f.template_id
       LEFT JOIN public.template_versions v ON v.id=t.current_version_id
       LEFT JOIN public.template_images i ON i.template_version_id=v.id AND i.slot=v.thumbnail_slot
       ORDER BY f.position`,
    );
    return { active: state?.active ?? false, requiredCount: 7,
      templates: rows.map(({thumbnail_key,...row}) => ({ ...camelRow(row), thumbnailUrl: thumbnail_key ? storage.resolvePublicImageUrl(thumbnail_key) : null })) };
  }

  return {
    dashboard: actor => secured(actor, async db => {
      const { rows: [totals] } = await db.query(`SELECT
        (SELECT count(*)::integer FROM public.profiles WHERE role='USER') AS users,
        (SELECT count(*)::integer FROM public.templates) AS templates,
        (SELECT count(*)::integer FROM public.templates WHERE status='PUBLISHED') AS published_templates,
        (SELECT count(*)::integer FROM public.categories WHERE is_active) AS active_categories,
        (SELECT count(*)::integer FROM public.storage_jobs WHERE status='PENDING') AS pending_storage_jobs,
        (SELECT count(*)::integer FROM public.storage_jobs WHERE status='FAILED') AS failed_storage_jobs,
        (SELECT active FROM public.featured_collection_state WHERE singleton) AS collection_active`);
      return { ...camelRow(totals), unavailable: ["orders","payments","revenue","invitations","refunds","reports"] };
    }),

    listTemplates: (actor, query) => secured(actor, db => pageQuery(db, query, {
      table:"public.templates", filters:[["x.status",query.status],["x.category_id",query.categoryId]],
      search:"concat_ws(' ',x.name,x.slug,x.description)",name:"lower(x.name)",
    })),

    createTemplate(actor, input, requestKey) {
      const { idempotencyKey, ...data } = input;
      return drafts.createDraft(actor, { ...data, slug:data.slug ?? slugFor(data.name) }, requestKey ?? idempotencyKey);
    },

    templateDetail: (actor, id) => secured(actor, async db => {
      const template = await templateById(db, id);
      const { rows: versions } = await db.query(`SELECT *,${revision} AS revision FROM public.template_versions WHERE template_id=$1 ORDER BY version DESC`, [id]);
      const { rows: bundles } = await db.query(
        `SELECT tb.bundle_id,b.name,b.slug,b.price::text,tb.price_override::text,tb.is_active,
           b.is_active AS bundle_active FROM public.template_bundles tb JOIN public.bundles b ON b.id=tb.bundle_id
         WHERE tb.template_id=$1 ORDER BY b.name,b.id`, [id],
      );
      return { ...camelRow(template), versions: versions.map(publicVersion), bundles:bundles.map(camelRow) };
    }),

    async updateTemplate(actor, id, values) {
      return drafts.updateDraftMetadata(actor, id, values, { partial:true,allowPublished:true });
    },

    listVersions: (actor, id, query) => secured(actor, async db => {
      await templateById(db,id);
      return pageQuery(db, query, {
        table:"public.template_versions",columns:`x.*,${revision} AS revision`,filters:[["x.template_id",id],["x.status",query.status]],
        search:"concat_ws(' ',x.version::text,x.release_notes)",name:"x.version DESC",translate:publicVersion,
      });
    }),

    retireTemplate: (actor,id,input,mode) => secured(actor, async db => {
      await lockCollection(db);
      const current=await templateById(db,id,true);
      const target=mode==="archive"?"ARCHIVED":"REMOVED";
      if (current.status===target) return camelRow(current);
      if (current.status==="REMOVED") throw new ApiError(409,"TEMPLATE_REMOVED","Template sudah dihapus dari katalog.");
      const { rows: featured }=await db.query("SELECT position FROM public.featured_collection WHERE template_id=$1",[id]);
      if (featured.length&&!input.templateIds) {
        throw new ApiError(409,"COLLECTION_REPLACEMENT_REQUIRED","Pilih pengganti dalam koleksi sebelum melanjutkan.");
      }
      await db.query("SELECT id FROM public.template_versions WHERE template_id=$1 ORDER BY id FOR UPDATE",[id]);
      const {rows: activeSessions}=await db.query(
        `SELECT s.* FROM public.upload_sessions s JOIN public.template_versions v ON v.id=s.template_version_id
         WHERE v.template_id=$1 AND s.status IN ('OPEN','FINALIZING') FOR UPDATE OF s`,[id],
      );
      for (const session of activeSessions) await discardUploadSession(db,session,"EXPIRED");
      const timeColumn=mode==="archive"?"archived_at":"removed_at";
      const {rows:[updated]}=await db.query(
        `UPDATE public.templates SET status=$2,${timeColumn}=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,[id,target],
      );
      if (input.templateIds) await db.query("SELECT public.replace_featured_collection($1::uuid[],$2)",[input.templateIds,actor]);
      await audit(db,actor,target==="ARCHIVED"?"ARCHIVE_TEMPLATE":"REMOVE_TEMPLATE","template",id,
        {before:{status:current.status},after:{status:updated.status,templateIds:input.templateIds},reason:input.reason});
      return camelRow(updated);
    }),

    listCategories: (actor,query) => secured(actor,db=>pageQuery(db,query,{
      table:"public.categories",search:"concat_ws(' ',x.name,x.slug,x.description)",name:"x.sort_order,lower(x.name)",
      filters:[["x.is_active",query.active]],
    })),

    createCategory: (actor,input) => secured(actor,async db=>{
      const {rows:[category]}=await db.query(
        "INSERT INTO public.categories (name,slug,description,is_active,sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING *",
        [input.name,input.slug,input.description,input.isActive,input.sortOrder],
      );
      await audit(db,actor,"CREATE_CATEGORY","category",category.id,{after:camelRow(category)});
      return camelRow(category);
    }),

    updateCategory: (actor,id,input) => secured(actor,async db=>{
      const current=await expectRow(db,"public.categories",id);
      if (input.isActive===false && current.is_active) {
        const {rows}=await db.query("SELECT id FROM public.templates WHERE category_id=$1 AND status='PUBLISHED' LIMIT 1",[id]);
        if (rows.length) throw new ApiError(409,"CATEGORY_IN_USE","Kategori masih dipakai template terbit.");
      }
      const updated=await patchRow(db,"public.categories",id,input,categoryFields);
      await audit(db,actor,"UPDATE_CATEGORY","category",id,{before:camelRow(current),after:camelRow(updated)});
      return camelRow(updated);
    }),

    listBundles: (actor,query) => secured(actor,db=>pageQuery(db,query,{
      table:"public.bundles",columns:offerColumns,name:"lower(x.name)",search:"concat_ws(' ',x.name,x.slug,x.description)",
    })),

    createBundle: (actor,input) => secured(actor,async db=>{
      const {rows:[record]}=await db.query(
        `INSERT INTO public.bundles (name,slug,description,price,duration_days,activation_window_days,max_photos,max_music_size,
          extension_price,extension_enabled,features,is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12) RETURNING *`,
        [input.name,input.slug,input.description,input.price,input.durationDays,input.activationWindowDays,input.maxPhotos,input.maxMusicSize,
          input.extensionPrice,input.extensionEnabled,JSON.stringify(input.features),input.isActive],
      );
      await audit(db,actor,"CREATE_BUNDLE","bundle",record.id,{after:bundleView(record)});
      return bundleView(record);
    }),

    updateBundle: (actor,id,input) => secured(actor,async db=>{
      const current=await expectRow(db,"public.bundles",id);
      const updated=await patchRow(db,"public.bundles",id,input,bundleFields);
      await audit(db,actor,"UPDATE_BUNDLE","bundle",id,{before:bundleView(current),after:bundleView(updated)});
      return bundleView(updated);
    }),

    assignBundles: (actor,id,{bundles}) => secured(actor,async db=>{
      const template=await templateById(db,id,true);
      if (["ARCHIVED","REMOVED"].includes(template.status)) throw new ApiError(409,"TEMPLATE_NOT_EDITABLE","Template tidak dapat diubah.");
      const { rows: before } = await db.query(
        "SELECT bundle_id,price_override::text FROM public.template_bundles WHERE template_id=$1 AND is_active",[id],
      );
      await setTemplateBundles(db,id,bundles);
      await audit(db,actor,"ASSIGN_TEMPLATE_BUNDLES","template",id,{before:before.map(camelRow),after:bundles});
      return {templateId:id,bundles};
    }),

    getCollection: actor => secured(actor,getCollection),
    updateCollection: (actor,{templateIds}) => secured(actor,async db=>{
      await db.query("SELECT public.replace_featured_collection($1::uuid[],$2)",[templateIds,actor]);
      return getCollection(db);
    }),

    listAudit: (actor,query) => secured(actor,db=>pageQuery(db,query,{
      table:"public.audit_logs",search:"concat_ws(' ',x.action,x.resource_type,x.resource_id,x.reason)",
      filters:[["x.actor_id",query.actorId],["x.action",query.action],["x.resource_type",query.resourceType]],
      name:"x.action,x.created_at DESC",
    })),

    listJobs: (actor,query) => secured(actor,db=>pageQuery(db,query,{
      table:"public.storage_jobs",search:"concat_ws(' ',x.job_type,x.bucket,x.object_key)",filters:[["x.status",query.status]],name:"x.job_type,x.created_at DESC",
    })),

    retryJob: (actor,id,{reason}) => secured(actor,async db=>{
      const job=await expectRow(db,"public.storage_jobs",id);
      if (job.status!=="FAILED") throw new ApiError(409,"JOB_NOT_FAILED","Hanya job gagal yang dapat diulang.");
      if (!job.upload_session_id || !["DELETE_STAGE","DELETE_ORPHAN"].includes(job.job_type)) {
        throw new ApiError(422,"JOB_UNSUPPORTED","Job ini tidak terhubung ke sesi cleanup yang didukung.");
      }
      const {rows:[updated]}=await db.query(
        `UPDATE public.storage_jobs SET status='PENDING',retry_count=0,next_attempt_at=clock_timestamp(),
         last_error=NULL,completed_at=NULL,updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,[id],
      );
      await audit(db,actor,"RETRY_STORAGE_JOB","storage_job",id,{before:{status:job.status},after:{status:updated.status},reason});
      return camelRow(updated);
    }),
  };
}
