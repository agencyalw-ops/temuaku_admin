import { createHash } from "node:crypto";
import { buckets } from "../storage/config.mjs";
import { discardUploadSession } from "../storage/session-records.mjs";
import { ApiError } from "./http.mjs";
import { audit, camelRow, expectRow, lockCollection, pageQuery, patchRow, publicVersion, revision, templateById } from "./db.mjs";
import { readOrderSettings, writeOrderSettings } from "../user-api/order-settings.mjs";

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

  // Mobile "Template Unggulan" (Mobile Page System PRD §5): the ordered selection with what the public list needs and
  // why an entry would be hidden (issues). Same rules as the view mobile_featured_catalog.
  async function mobileEntries(db, ids) {
    const { rows } = await db.query(
      `SELECT s.position::integer AS position,s.id AS requested_id,t.id,t.name,t.slug,t.status,cat.name AS category_name,cat.is_active AS category_active,
         (t.status='PUBLISHED' AND v.status='PUBLISHED') AS published,i.object_key AS thumbnail_key,
         (SELECT min(coalesce(tb.price_override,b.price))::text FROM public.template_bundles tb JOIN public.bundles b ON b.id=tb.bundle_id
          WHERE tb.template_id=t.id AND tb.is_active AND b.is_active) AS starting_price
       FROM unnest($1::uuid[]) WITH ORDINALITY AS s(id,position)
       LEFT JOIN public.templates t ON t.id=s.id
       LEFT JOIN public.categories cat ON cat.id=t.category_id
       LEFT JOIN public.template_versions v ON v.id=t.current_version_id
       LEFT JOIN public.template_images i ON i.template_version_id=v.id AND i.slot=v.thumbnail_slot AND i.bucket='${buckets.images}'
       ORDER BY s.position`, [ids]);
    return rows.map(row => {
      const issues = !row.id ? ["Template tidak ditemukan"] : [
        !row.published && "Belum/tidak lagi terbit", row.category_active === false && "Kategori nonaktif",
        !row.thumbnail_key && "Belum ada gambar thumbnail", row.starting_price === null && "Belum ada paket aktif",
      ].filter(Boolean);
      return { id:row.id ?? row.requested_id, name:row.name, slug:row.slug, status:row.status, category:row.category_name,
        thumbnailUrl:row.thumbnail_key ? storage.resolvePublicImageUrl(row.thumbnail_key) : null, startingPrice:row.starting_price,
        position:row.position, available:issues.length === 0, issues };
    });
  }

  async function getMobileFeatured(db) {
    const { rows: [state] } = await db.query("SELECT revision::text,updated_by,updated_at FROM public.mobile_featured_state WHERE singleton");
    const { rows } = await db.query("SELECT template_id FROM public.mobile_featured_templates ORDER BY position");
    return { revision:Number(state.revision), maxCount:3, updatedBy:state.updated_by, updatedAt:state.updated_at,
      templates:await mobileEntries(db, rows.map(row => row.template_id)) };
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
        (SELECT count(*)::integer FROM public.template_versions WHERE status='FAILED') AS failed_versions,
        (SELECT count(*)::integer FROM public.upload_sessions WHERE status='OPEN' AND expires_at<=clock_timestamp()) AS expired_upload_sessions,
        (SELECT active FROM public.featured_collection_state WHERE singleton) AS collection_active`);
      return { ...camelRow(totals), collectionRequired: 7, unavailable: ["customers","reports"] };
    }),

    listTemplates: (actor, query) => secured(actor, db => pageQuery(db, query, {
      table:"public.templates",
      columns:`x.*,(SELECT i.object_key FROM public.template_versions v JOIN public.template_images i
        ON i.template_version_id=v.id AND i.slot=v.thumbnail_slot AND i.bucket='template-images'
        WHERE v.template_id=x.id ORDER BY (v.id=x.current_version_id) DESC NULLS LAST,v.version DESC LIMIT 1) AS thumbnail_key`,
      translate:({thumbnail_key,...row})=>({...camelRow(row),thumbnailUrl:thumbnail_key?storage.resolvePublicImageUrl(thumbnail_key):null}),
      filters:[["x.status",query.status],["x.category_id",query.categoryId]],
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

    // Permanent delete, only for a template that never reached customers: status DRAFT, no PUBLISHED/RETIRED version
    // (the database keeps published content immutable), no order or invitation. Rows go in one transaction in an order
    // that satisfies every foreign key; the Storage objects (sections, CSS, manifest, images, assets, staged uploads)
    // are deleted after the commit. Published templates are archived or removed from the catalog instead.
    deleteTemplate: async (actor,id,input) => {
      const objects=await secured(actor, async db => {
        await lockCollection(db);
        const template=await templateById(db,id,true);
        const {rows:versions}=await db.query(
          "SELECT id,status,css_key,manifest_key FROM public.template_versions WHERE template_id=$1 ORDER BY id FOR UPDATE",[id]);
        if (template.status!=="DRAFT" || versions.some(version=>["PUBLISHED","RETIRED"].includes(version.status))) {
          throw new ApiError(409,"TEMPLATE_NOT_DELETABLE",
            "Hanya template draf yang belum pernah terbit yang dapat dihapus permanen. Arsipkan atau keluarkan template ini dari katalog.");
        }
        const ids=versions.map(version=>version.id);
        const {rows:[usage]}=await db.query(
          `SELECT (SELECT count(*) FROM public.orders WHERE template_version_id=ANY($1::uuid[]))::integer AS orders,
             (SELECT count(*) FROM public.invitations WHERE template_version_id=ANY($1::uuid[]))::integer AS invitations,
             (SELECT count(*) FROM public.featured_collection WHERE template_id=$2)::integer AS featured`,[ids,id]);
        if (usage.orders||usage.invitations||usage.featured) {
          throw new ApiError(409,"TEMPLATE_IN_USE","Template sudah dipakai pesanan, undangan, atau koleksi sehingga tidak dapat dihapus.");
        }
        const keys=new Map();
        const add=(bucket,key)=>{ if (bucket&&key) keys.set(bucket+"/"+key,{bucket,key}); };
        for (const version of versions) { add(buckets.files,version.css_key); add(buckets.files,version.manifest_key); }
        const collect=async (sql,map)=>{ for (const row of (await db.query(sql,[ids])).rows) map(row); };
        await collect("SELECT html_key FROM public.template_sections WHERE template_version_id=ANY($1::uuid[])",row=>add(buckets.files,row.html_key));
        await collect("SELECT bucket,object_key FROM public.template_images WHERE template_version_id=ANY($1::uuid[])",row=>add(row.bucket,row.object_key));
        await collect("SELECT bucket,object_key FROM public.template_assets WHERE template_version_id=ANY($1::uuid[])",row=>add(row.bucket,row.object_key));
        await collect("SELECT object_key,small_key FROM public.template_preview_shots WHERE template_version_id=ANY($1::uuid[])",row=>{
          add(buckets.images,row.object_key); add(buckets.images,row.small_key);
        });
        await collect("SELECT planned_objects FROM public.upload_sessions WHERE template_version_id=ANY($1::uuid[])",row=>{
          for (const item of row.planned_objects??[]) { add(buckets.staging,item.stagingKey); add(item.bucket,item.key); }
        });
        await collect(
          `SELECT j.bucket,j.object_key FROM public.storage_jobs j JOIN public.upload_sessions s ON s.id=j.upload_session_id
           WHERE s.template_version_id=ANY($1::uuid[])`,row=>add(row.bucket,row.object_key));

        await db.query("UPDATE public.templates SET current_version_id=NULL WHERE id=$1 AND current_version_id IS NOT NULL",[id]);
        await db.query("UPDATE public.template_versions SET thumbnail_slot=NULL WHERE id=ANY($1::uuid[]) AND thumbnail_slot IS NOT NULL",[ids]);
        for (const table of ["template_preview_shots","template_sections","template_images","template_assets"]) {
          await db.query(`DELETE FROM public.${table} WHERE template_version_id=ANY($1::uuid[])`,[ids]);
        }
        await db.query(
          `DELETE FROM public.storage_jobs WHERE upload_session_id IN
             (SELECT id FROM public.upload_sessions WHERE template_version_id=ANY($1::uuid[]))`,[ids]);
        await db.query("DELETE FROM public.upload_sessions WHERE template_version_id=ANY($1::uuid[])",[ids]);
        await db.query("DELETE FROM public.template_bundles WHERE template_id=$1",[id]);
        await db.query("DELETE FROM public.template_versions WHERE template_id=$1",[id]);
        await db.query("DELETE FROM public.templates WHERE id=$1",[id]);
        await audit(db,actor,"DELETE_TEMPLATE","template",id,
          {before:{name:template.name,slug:template.slug,status:template.status,versions:versions.length},reason:input.reason});
        return [...keys.values()];
      });
      // Outside the transaction: a failed Storage call leaves an unreferenced object, never a broken template.
      let failed=0;
      for (const {bucket,key} of objects) {
        try { await storage.deleteObject(bucket,key); } catch { failed++; }
      }
      return {deleted:true,objects:objects.length,storageFailures:failed};
    },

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
        const {rows:[usage]}=await db.query("SELECT count(*)::integer AS count FROM public.templates WHERE category_id=$1 AND status='PUBLISHED'",[id]);
        if (usage.count) {
          throw new ApiError(409,"CATEGORY_IN_USE","Kategori masih dipakai "+usage.count+" template terbit. Pindahkan template ke kategori lain sebelum menonaktifkan.");
        }
      }
      const updated=await patchRow(db,"public.categories",id,input,categoryFields);
      await audit(db,actor,"UPDATE_CATEGORY","category",id,{before:camelRow(current),after:camelRow(updated)});
      return camelRow(updated);
    }),

    deleteCategory: (actor,id,{reason}) => secured(actor,async db=>{
      const current=await expectRow(db,"public.categories",id);
      const {rows:[usage]}=await db.query("SELECT count(*)::integer AS count FROM public.templates WHERE category_id=$1",[id]);
      if (usage.count) {
        throw new ApiError(409,"CATEGORY_IN_USE","Kategori dipakai "+usage.count+" template. Pindahkan template ke kategori lain atau nonaktifkan kategori.");
      }
      await db.query("DELETE FROM public.categories WHERE id=$1",[id]);
      await audit(db,actor,"DELETE_CATEGORY","category",id,{before:camelRow(current),reason});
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
      if (input.isActive===false && current.is_active) {
        // A published template must keep at least one active bundle, otherwise it can no longer be purchased.
        const {rows:stranded}=await db.query(
          `SELECT t.name FROM public.templates t
           JOIN public.template_bundles tb ON tb.template_id=t.id AND tb.bundle_id=$1 AND tb.is_active
           WHERE t.status='PUBLISHED' AND NOT EXISTS (
             SELECT 1 FROM public.template_bundles o JOIN public.bundles b ON b.id=o.bundle_id
             WHERE o.template_id=t.id AND o.is_active AND b.is_active AND o.bundle_id<>$1)
           ORDER BY t.name LIMIT 5`,[id],
        );
        if (stranded.length) {
          throw new ApiError(409,"BUNDLE_REQUIRED","Paket ini satu-satunya paket aktif untuk template terbit: "+
            stranded.map(row=>row.name).join(", ")+". Tetapkan paket lain pada template tersebut terlebih dahulu.");
        }
      }
      const updated=await patchRow(db,"public.bundles",id,input,bundleFields);
      await audit(db,actor,"UPDATE_BUNDLE","bundle",id,{before:bundleView(current),after:bundleView(updated)});
      return bundleView(updated);
    }),

    deleteBundle: (actor,id,{reason}) => secured(actor,async db=>{
      const current=await expectRow(db,"public.bundles",id);
      const {rows:[usage]}=await db.query("SELECT count(DISTINCT template_id)::integer AS count FROM public.template_bundles WHERE bundle_id=$1",[id]);
      if (usage.count) {
        throw new ApiError(409,"BUNDLE_IN_USE","Paket pernah dipasang pada "+usage.count+" template. Nonaktifkan paket agar harga dan riwayatnya tetap terjaga.");
      }
      await db.query("DELETE FROM public.bundles WHERE id=$1",[id]);
      await audit(db,actor,"DELETE_BUNDLE","bundle",id,{before:bundleView(current),reason});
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

    getMobileFeatured: actor => secured(actor,getMobileFeatured),
    // Replaces the whole ordered list atomically. The state row lock serialises saves; expectedRevision rejects a
    // save based on a stale read; template rows are share-locked so they cannot be retired while being validated.
    updateMobileFeatured: (actor,{templateIds,expectedRevision}) => secured(actor,async db=>{
      const { rows: [state] } = await db.query("SELECT revision::text FROM public.mobile_featured_state WHERE singleton FOR UPDATE");
      if (Number(state.revision)!==expectedRevision) {
        throw new ApiError(409,"STALE_REVISION","Daftar ini sudah diubah admin lain. Muat ulang lalu simpan kembali.");
      }
      if (templateIds.length) await db.query("SELECT id FROM public.templates WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE",[templateIds]);
      const entries=await mobileEntries(db,templateIds);
      const blocked=entries.filter(entry=>!entry.available);
      if (blocked.length) {
        throw new ApiError(409,"TEMPLATE_UNAVAILABLE","Template ini tidak dapat ditampilkan: "+
          blocked.map(entry=>(entry.name??entry.id)+" ("+entry.issues.join(", ")+")").join("; ")+".");
      }
      const { rows: before } = await db.query("SELECT template_id FROM public.mobile_featured_templates ORDER BY position");
      const previous=before.map(row=>row.template_id);
      if (previous.join()===templateIds.join()) return getMobileFeatured(db);
      await db.query("DELETE FROM public.mobile_featured_templates");
      await db.query(
        `INSERT INTO public.mobile_featured_templates (template_id,position,updated_by)
         SELECT id,position::smallint,$2 FROM unnest($1::uuid[]) WITH ORDINALITY AS item(id,position)`,[templateIds,actor]);
      await db.query("UPDATE public.mobile_featured_state SET revision=revision+1,updated_by=$1,updated_at=clock_timestamp() WHERE singleton",[actor]);
      await audit(db,actor,"REPLACE_MOBILE_FEATURED","mobile_featured","1",{before:previous,after:templateIds});
      return getMobileFeatured(db);
    }),

    listAudit: (actor,query) => secured(actor,db=>pageQuery(db,query,{
      table:"public.audit_logs",search:"concat_ws(' ',x.action,x.resource_type,x.resource_id,x.reason)",
      filters:[["x.actor_id",query.actorId],["x.action",query.action],["x.resource_type",query.resourceType],["x.resource_id",query.resourceId]],
      name:"x.action,x.created_at DESC",
    })),

    listUploadSessions: (actor,query) => secured(actor,db=>pageQuery(db,query,{
      table:"public.upload_sessions",filters:[],search:"concat_ws(' ',x.status::text,x.id::text)",
      columns:`x.id,x.status,x.actor_id,x.template_version_id,x.created_at,x.updated_at,x.expires_at,
        jsonb_array_length(x.planned_objects) AS object_count,
        (SELECT t.name FROM public.template_versions v JOIN public.templates t ON t.id=v.template_id
         WHERE v.id=x.template_version_id) AS template_name`,
      name:"x.created_at DESC",
    })),

    uploadSessionDetail: (actor,id) => secured(actor,async db=>{
      const {rows:[session]}=await db.query(
        `SELECT s.*,v.version,t.id AS template_id,t.name AS template_name FROM public.upload_sessions s
         JOIN public.template_versions v ON v.id=s.template_version_id JOIN public.templates t ON t.id=v.template_id WHERE s.id=$1`,[id],
      );
      if (!session) throw new ApiError(404,"SESSION_NOT_FOUND","Sesi upload tidak ditemukan.");
      const {rows:jobs}=await db.query(
        `SELECT id,job_type,bucket,object_key,status,retry_count,next_attempt_at,last_error,completed_at
         FROM public.storage_jobs WHERE upload_session_id=$1 ORDER BY created_at,id`,[id],
      );
      return {
        id:session.id,status:session.status,actorId:session.actor_id,versionId:session.template_version_id,version:session.version,
        templateId:session.template_id,templateName:session.template_name,createdAt:session.created_at,updatedAt:session.updated_at,
        expiresAt:session.expires_at,expired:session.status==="OPEN"&&Date.parse(session.expires_at)<=Date.now(),
        objects:session.planned_objects.map(item=>({
          kind:item.input.kind,slot:item.input.slot??null,sectionKey:item.input.sectionKey??item.input.section?.sectionKey??null,
          name:item.input.name??null,mimeType:item.input.mimeType,size:item.input.size??null,
          stagingBucket:buckets.staging,stagingKey:item.stagingKey,bucket:item.bucket,key:item.key,
          checksum:item.checksum??null,copiedFromVersion:Boolean(item.source),
        })),
        jobs:jobs.map(camelRow),
      };
    }),

    configuration: actor => secured(actor,async db=>{
      await db.query("SELECT 1");
      return {database:true,storage:Boolean(process.env.SUPABASE_URL&&process.env.SUPABASE_SECRET_KEY),
        auth:Boolean(process.env.SUPABASE_URL&&(process.env.SUPABASE_PUBLISHABLE_KEY||process.env.SUPABASE_SECRET_KEY))};
    }),

    // Assisted Order PRD v1.4 §3: service mode and WhatsApp business number (platform_settings), audited.
    orderSettings: actor => secured(actor,db=>readOrderSettings(db)),
    updateOrderSettings: (actor,input) => secured(actor,async db=>{
      let change;
      try { change=await writeOrderSettings(db,actor,input); }
      catch (error) {
        if (error.code==="STALE_REVISION") throw new ApiError(409,"STALE_REVISION",error.message);
        if (error.code==="INVALID_WHATSAPP") throw new ApiError(422,"INVALID_WHATSAPP",error.message,{whatsappNumber:error.message});
        throw error;
      }
      const values=({serviceMode,whatsappNumber})=>({serviceMode,whatsappNumber});
      await audit(db,actor,"UPDATE_ORDER_SETTINGS","platform_setting","order",{before:values(change.before),after:values(change.after),reason:input.reason});
      return change.after;
    }),

    listJobs: (actor,query) => secured(actor,db=>pageQuery(db,query,{
      table:"public.storage_jobs",search:"concat_ws(' ',x.job_type,x.bucket,x.object_key)",filters:[["x.status",query.status]],name:"x.job_type,x.created_at DESC",
    })),

    retryJob: (actor,id,{reason}) => secured(actor,async db=>{
      const job=await expectRow(db,"public.storage_jobs",id);
      if (job.status!=="FAILED") throw new ApiError(409,"JOB_NOT_FAILED","Hanya job gagal yang dapat diulang.");
      const invitationMedia=job.job_type==="DELETE_INVITATION_MEDIA"&&job.bucket===buckets.media;
      if (!invitationMedia && (!job.upload_session_id || !["DELETE_STAGE","DELETE_ORPHAN"].includes(job.job_type))) {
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
