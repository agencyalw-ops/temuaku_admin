import { buckets } from "../storage/config.mjs";
import { queueDeletion } from "../storage/postgres.mjs";
import { openDraftUploadSession, sessionView } from "../storage/session-records.mjs";
import { ApiError } from "./http.mjs";
import { importLimits, importTemplateHtml } from "../templates/import.mjs";
import { setTemplateBundles } from "./catalog.mjs";
import { audit, camelRow, draftVersion, publicVersion, revision, templateById, touchVersion, versionById } from "./db.mjs";

const sectionFields = "id,template_version_id,section_key,name,section_type,sort_order,is_required,is_enabled,checksum,created_at,updated_at";
const imageFields = "id,template_version_id,slot,name,bucket,object_key,mime_type,file_size::text,width,height,checksum";
function imageView(row, storage) {
  const { object_key, bucket, ...data } = row;
  return { ...camelRow(data), url: bucket === buckets.images ? storage.resolvePublicImageUrl(object_key) : null };
}

async function withoutStagedItem(db, versionId, match) {
  const { rows: [session] }=await db.query(
    "SELECT id,planned_objects FROM public.upload_sessions WHERE template_version_id=$1 AND status='OPEN' FOR UPDATE",[versionId],
  );
  if (!session) return;
  const removed=session.planned_objects.filter(match);
  if (!removed.length) return;
  await db.query("UPDATE public.upload_sessions SET planned_objects=$2::jsonb,updated_at=now() WHERE id=$1",
    [session.id,JSON.stringify(session.planned_objects.filter(item=>!match(item)))]);
  for (const item of removed) await queueDeletion(db,session.id,"DELETE_STAGE",buckets.staging,item.stagingKey,item.reapAfter);
}

async function orphan(db, versionId, bucket, key, digest) {
  if (!digest) return;
  const { rows: [session] }=await db.query(
    `SELECT id FROM public.upload_sessions WHERE template_version_id=$1 AND status='COMPLETED'
       AND planned_objects @> jsonb_build_array(jsonb_build_object('bucket',$2::text,'key',$3::text,'checksum',$4::text))
     ORDER BY updated_at DESC LIMIT 1`,[versionId,bucket,key,digest],
  );
  if (session) await queueDeletion(db,session.id,"DELETE_ORPHAN",bucket,key);
}

function editorView(row) {
  return { thumbnailSlot: row?.thumbnail_slot ?? null, manifestText: row?.manifest_text ?? null, updatedAt: row?.updated_at ?? null };
}

function ensureSection(required, enabled) {
  if (required && !enabled) throw new ApiError(422,"REQUIRED_SECTION","Section wajib harus tetap aktif.");
}

export function createAssetApi({ secured, upload, storage, limits }) {
  function finalizeSession(actor, versionId, sessionId, slot, stagingKey) {
    if (sessionId) return upload.finalizeUploadSession(actor,sessionId,{versionId,slot,stagingKey});
  }

  return {
    finalizeSession,

    currentSession: (actor,id) => secured(actor,async db=>{
      await versionById(db,id);
      const {rows:[session]}=await db.query(
        `SELECT * FROM public.upload_sessions WHERE template_version_id=$1 AND actor_id=$2
         ORDER BY created_at DESC,id DESC LIMIT 1`,[id,actor],
      );
      if (!session) return null;
      const view=sessionView(session);
      const expired=Date.parse(view.expiresAt)<=Date.now();
      const objects=[];
      for (const item of session.planned_objects) {
        const {kind,slot,section,name,field}=item.input;
        const uploaded=session.status==="COMPLETED" || (!expired && await storage.objectExists(buckets.staging,item.stagingKey));
        const previewUrl=uploaded&&["image","sample"].includes(kind)&&session.status==="OPEN"
          ? await storage.createSignedDownloadUrl(buckets.staging,item.stagingKey,120) : null;
        objects.push({kind,slot,sectionKey:section?.sectionKey,name,field,uploaded,previewUrl});
      }
      return {...view,expired,objects};
    }),

    async cancelSession(actor,id,sessionId) {
      await secured(actor,async db=>{
        const {rows}=await db.query(
          "SELECT id FROM public.upload_sessions WHERE id=$1 AND actor_id=$2 AND template_version_id=$3",
          [sessionId,actor,id],
        );
        if(!rows.length) throw new ApiError(404,"SESSION_NOT_FOUND","Sesi upload tidak ditemukan untuk versi ini.");
      });
      await upload.cancelUploadSession(actor,sessionId);
      await secured(actor,db=>db.query(
        `UPDATE public.template_version_editor_states e SET thumbnail_slot=NULL,updated_at=clock_timestamp()
         WHERE e.template_version_id=$1 AND e.thumbnail_slot IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.template_images i WHERE i.template_version_id=e.template_version_id AND i.slot=e.thumbnail_slot
           UNION ALL SELECT 1 FROM public.template_versions v JOIN public.templates t ON t.id=v.template_id
             JOIN public.photo_folder_items p ON p.folder_id=t.photo_folder_id AND p.role='image_'||e.thumbnail_slot
           WHERE v.id=e.template_version_id)`,[id],
      ));
    },

    editorState: (actor,id) => secured(actor,async db=>{
      await versionById(db,id);
      const {rows:[row]}=await db.query("SELECT * FROM public.template_version_editor_states WHERE template_version_id=$1",[id]);
      return editorView(row);
    }),

    saveEditorState: (actor,id,input) => secured(actor,async db=>{
      // Scratch state only: it is not part of the package, so it never touches the version revision.
      const version=await versionById(db,id);
      const template=await templateById(db,version.template_id);
      if (["ARCHIVED","REMOVED"].includes(template.status) || !["DRAFT","READY","FAILED"].includes(version.status)) {
        throw new ApiError(409,"VERSION_NOT_DRAFT","Versi ini tidak dapat diedit.");
      }
      const {rows:[row]}=await db.query(
        `INSERT INTO public.template_version_editor_states (template_version_id,thumbnail_slot,manifest_text,updated_by)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (template_version_id) DO UPDATE SET
           thumbnail_slot=CASE WHEN $5 THEN EXCLUDED.thumbnail_slot ELSE public.template_version_editor_states.thumbnail_slot END,
           manifest_text=CASE WHEN $6 THEN EXCLUDED.manifest_text ELSE public.template_version_editor_states.manifest_text END,
           updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()
         RETURNING *`,
        [id,input.thumbnailSlot??null,input.manifestText??null,actor,input.thumbnailSlot!==undefined,input.manifestText!==undefined],
      );
      return editorView(row);
    }),

    // Read-only: converts one HTML file into a staging plan. The wizard applies it through the normal upload flow,
    // so every piece is still verified again at finalization.
    importHtml: (actor,id,{html}) => secured(actor,async db=>{
      const version=await versionById(db,id);
      const template=await templateById(db,version.template_id);
      if (["ARCHIVED","REMOVED"].includes(template.status) || !["DRAFT","READY","FAILED"].includes(version.status)) {
        throw new ApiError(409,"VERSION_NOT_DRAFT","Versi ini tidak dapat diedit.");
      }
      if (version.manifest) {
        throw new ApiError(409,"ASSETS_FINALIZED","Paket aset versi ini sudah difinalisasi. Buat versi kosong baru untuk mengimpor file.");
      }
      if (Buffer.byteLength(html)>importLimits.maxBytes) throw new ApiError(422,"FILE_TOO_LARGE","File HTML melewati batas 1 MB.");
      return importTemplateHtml(html,{maxSections:limits.maxSections});
    }),

    inspectVersion: (actor,id) => secured(actor,async db=>{
      const version=await versionById(db,id);
      const {rows:sections}=await db.query("SELECT "+sectionFields+" FROM public.template_sections WHERE template_version_id=$1 ORDER BY sort_order,id",[id]);
      const {rows:images}=await db.query("SELECT "+imageFields+" FROM public.template_images WHERE template_version_id=$1 ORDER BY slot",[id]);
      const {rows:files}=await db.query(
        `SELECT id,asset_type,object_key,mime_type,file_size::text,checksum,created_at FROM public.template_assets
         WHERE template_version_id=$1 ORDER BY object_key`,[id],
      );
      return {
        ...publicVersion(version),checksum:version.checksum,cssKey:version.css_key,cssChecksum:version.css_checksum,
        manifestKey:version.manifest_key,manifestChecksum:version.manifest_checksum,
        sections:sections.map(camelRow),images:images.map(row=>imageView(row,storage)),assets:files.map(camelRow),
      };
    }),

    startSession: (actor,id,{idempotencyKey}) => secured(actor,async db=>{
      const {rows:[previous]}=await db.query(
        "SELECT * FROM public.upload_sessions WHERE actor_id=$1 AND idempotency_key=$2",[actor,idempotencyKey],
      );
      if (previous) {
        if (previous.template_version_id!==id) throw new ApiError(409,"IDEMPOTENCY_CONFLICT","Idempotency key sudah dipakai.");
        return sessionView(previous);
      }
      const {version}=await draftVersion(db,id,{allowOpenUpload:true});
      return openDraftUploadSession(db,version,actor,idempotencyKey,limits.sessionMinutes);
    }),

    signedUpload(actor,id,{sessionId,sectionKey,replace,...input}) {
      return upload.createSignedUploadUrl(actor,sessionId,input,{versionId:id,sectionKey,replace});
    },

    listSections: (actor,id) => secured(actor,async db=>{
      await versionById(db,id);
      const {rows}=await db.query("SELECT "+sectionFields+" FROM public.template_sections WHERE template_version_id=$1 ORDER BY sort_order,id",[id]);
      return rows.map(camelRow);
    }),

    createSection: (actor,id,input) => secured(actor,async db=>{
      const {version}=await draftVersion(db,id,{allowOpenUpload:true});
      ensureSection(input.required,input.enabled);
      const {rows:[summary]}=await db.query(
        "SELECT count(*)::integer AS count,coalesce(max(sort_order),0)::integer AS highest FROM public.template_sections WHERE template_version_id=$1",[id],
      );
      if(summary.count>=limits.maxSections) throw new ApiError(422,"UPLOAD_LIMIT","Jumlah section melewati batas.");
      const key=version.template_id+"/"+version.version+"/sections/"+input.sectionKey+".html";
      if (input.htmlKey!==undefined && input.htmlKey!==key) {
        throw new ApiError(422,"SECTION_KEY_UNVERIFIED","Object key section ditentukan oleh server.");
      }
      const {rows:[result]}=await db.query(
        `INSERT INTO public.template_sections (template_version_id,section_key,name,section_type,html_key,sort_order,is_required,is_enabled)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${sectionFields}`,
        [id,input.sectionKey,input.name,input.type,key,summary.highest+1,input.required,input.enabled],
      );
      await touchVersion(db,id);
      await audit(db,actor,"CREATE_SECTION","template_section",result.id,{after:camelRow(result)});
      return camelRow(result);
    }),

    updateSection: (actor,id,sectionId,input) => secured(actor,async db=>{
      await draftVersion(db,id,{allowOpenUpload:true});
      const {rows:[current]}=await db.query(
        "SELECT "+sectionFields+" FROM public.template_sections WHERE id=$1 AND template_version_id=$2 FOR UPDATE",[sectionId,id],
      );
      if (!current) throw new ApiError(404,"SECTION_NOT_FOUND","Section tidak ditemukan.");
      const required=input.required??current.is_required;
      const enabled=input.enabled??current.is_enabled;
      ensureSection(required,enabled);
      const {rows:[updated]}=await db.query(
        `UPDATE public.template_sections SET name=$3,section_type=$4,is_required=$5,is_enabled=$6,updated_at=clock_timestamp()
         WHERE id=$1 AND template_version_id=$2 RETURNING ${sectionFields}`,
        [sectionId,id,input.name??current.name,input.type??current.section_type,required,enabled],
      );
      await touchVersion(db,id);
      await audit(db,actor,"UPDATE_SECTION","template_section",sectionId,{before:camelRow(current),after:camelRow(updated)});
      return camelRow(updated);
    }),

    deleteSection: (actor,id,sectionId) => secured(actor,async db=>{
      await draftVersion(db,id,{allowOpenUpload:true});
      const {rows:[current]}=await db.query(
        "SELECT * FROM public.template_sections WHERE id=$1 AND template_version_id=$2 FOR UPDATE",[sectionId,id],
      );
      if (!current) throw new ApiError(404,"SECTION_NOT_FOUND","Section tidak ditemukan.");
      if (current.is_required) throw new ApiError(422,"REQUIRED_SECTION","Section yang masih ditandai wajib tidak dapat dihapus.");
      await withoutStagedItem(db,id,item=>item.input?.kind==="section"&&item.input.section.sectionKey===current.section_key);
      await db.query("DELETE FROM public.template_sections WHERE id=$1",[sectionId]);
      await orphan(db,id,buckets.files,current.html_key,current.checksum);
      await touchVersion(db,id);
      await audit(db,actor,"DELETE_SECTION","template_section",sectionId,{before:{sectionKey:current.section_key,versionId:id}});
    }),

    orderSections: (actor,id,{sectionIds}) => secured(actor,async db=>{
      await draftVersion(db,id,{allowOpenUpload:true});
      await db.query("SELECT public.reorder_template_sections($1,$2,$3::uuid[])",[actor,id,sectionIds]);
      await touchVersion(db,id);
      return {versionId:id,sectionIds};
    }),

    images: (actor,id) => secured(actor,async db=>{
      await versionById(db,id);
      const {rows}=await db.query("SELECT "+imageFields+" FROM public.template_images WHERE template_version_id=$1 ORDER BY slot",[id]);
      return rows.map(row=>imageView(row,storage));
    }),

    // Sample photos for customer photo fields ({{groom_photo}}): shown only in previews, the demo and the catalog card.
    samples: (actor,id) => secured(actor,async db=>{
      await versionById(db,id);
      const {rows}=await db.query(
        `SELECT object_key,file_size::text,checksum FROM public.template_assets
         WHERE template_version_id=$1 AND asset_type='SAMPLE_PHOTO' ORDER BY object_key`,[id],
      );
      return rows.map(row=>({
        field:row.object_key.match(/\/samples\/([a-z][a-z0-9_]*)\.webp$/)?.[1]??null,fileSize:row.file_size,checksum:row.checksum,
        url:storage.resolvePublicImageUrl(row.object_key),
      }));
    }),

    deleteSample: (actor,id,field) => secured(actor,async db=>{
      const {version}=await draftVersion(db,id,{allowOpenUpload:true});
      await withoutStagedItem(db,id,item=>item.input?.kind==="sample"&&item.input.field===field);
      const key=version.template_id+"/"+version.version+"/samples/"+field+".webp";
      const {rows:[asset]}=await db.query(
        `DELETE FROM public.template_assets WHERE template_version_id=$1 AND bucket=$2 AND object_key=$3 AND asset_type='SAMPLE_PHOTO'
         RETURNING id,bucket,object_key,checksum`,[id,buckets.images,key],
      );
      if (asset) await orphan(db,id,asset.bucket,asset.object_key,asset.checksum);
      await touchVersion(db,id);
      await audit(db,actor,"DELETE_TEMPLATE_SAMPLE","template_version",id,{before:{field,attached:Boolean(asset)}});
    }),

    async attachImage(actor,id,slot,{sessionId,stagingKey}) {
      await finalizeSession(actor,id,sessionId,slot,stagingKey);
      return secured(actor,async db=>{
        const {rows:[image]}=await db.query("SELECT "+imageFields+" FROM public.template_images WHERE template_version_id=$1 AND slot=$2",[id,slot]);
        if (!image) throw new ApiError(404,"IMAGE_NOT_FOUND","Gambar slot tidak tersedia.");
        return imageView(image,storage);
      });
    },

    deleteImage: (actor,id,slot) => secured(actor,async db=>{
      await draftVersion(db,id,{allowOpenUpload:true});
      await withoutStagedItem(db,id,item=>item.input?.kind==="image"&&item.input.slot===slot);
      await db.query("UPDATE public.template_versions SET thumbnail_slot=NULL WHERE id=$1 AND thumbnail_slot=$2",[id,slot]);
      await db.query("UPDATE public.template_version_editor_states SET thumbnail_slot=NULL WHERE template_version_id=$1 AND thumbnail_slot=$2",[id,slot]);
      const {rows:[image]}=await db.query(
        `DELETE FROM public.template_images WHERE template_version_id=$1 AND slot=$2
         RETURNING id,bucket,object_key,checksum`,[id,slot],
      );
      if (image) await orphan(db,id,image.bucket,image.object_key,image.checksum);
      await touchVersion(db,id);
      await audit(db,actor,"DELETE_TEMPLATE_IMAGE","template_version",id,{before:{slot,attached:Boolean(image)}});
    }),

    async updateConfig(actor,id,{sessionId,cssKey,manifestKey,thumbnailSlot,bundleIds}) {
      if (sessionId && (cssKey!==undefined||manifestKey!==undefined)) {
        await secured(actor,async db=>{
          const version=await versionById(db,id);
          const prefix=version.template_id+"/"+version.version+"/";
          if ((cssKey!==undefined&&cssKey!==prefix+"style.css")||(manifestKey!==undefined&&manifestKey!==prefix+"manifest.json")) {
            throw new ApiError(422,"CONFIG_OBJECT_UNVERIFIED","Object key CSS dan manifest ditentukan oleh server.");
          }
        });
      }
      await finalizeSession(actor,id,sessionId);
      return secured(actor,async db=>{
        const { version,template }=await draftVersion(db,id);
        if ((cssKey!==undefined&&(cssKey!==version.css_key||!version.css_checksum)) ||
          (manifestKey!==undefined&&(manifestKey!==version.manifest_key||!version.manifest_checksum))) {
          throw new ApiError(422,"CONFIG_OBJECT_UNVERIFIED","CSS atau manifest harus berasal dari upload sesi yang tervalidasi.");
        }
        const slot=thumbnailSlot===undefined ? version.thumbnail_slot : thumbnailSlot;
        if (slot!==null) {
          // The version's own image or the template's photo folder (image_<slot>).
          const {rows}=await db.query(
            `SELECT 1 FROM public.template_images WHERE template_version_id=$1 AND slot=$2
             UNION ALL SELECT 1 FROM public.templates t JOIN public.photo_folder_items p
               ON p.folder_id=t.photo_folder_id AND p.role='image_'||$2::integer WHERE t.id=$3`,[id,slot,template.id]);
          if (!rows.length) throw new ApiError(422,"THUMBNAIL_NOT_FOUND","Thumbnail harus menunjuk gambar yang sudah diunggah atau ada di folder foto dasar.");
        }
        if (bundleIds!==undefined) {
          const {rows: currentOffers}=await db.query(
            "SELECT bundle_id,price_override::text FROM public.template_bundles WHERE template_id=$1 AND is_active",
            [template.id],
          );
          const overrides=new Map(currentOffers.map(item=>[item.bundle_id,item.price_override]));
          await setTemplateBundles(db,template.id,bundleIds.map(bundleId=>({bundleId,priceOverride:overrides.get(bundleId)??null})));
        }
        const { rows: [updated] }=await db.query(
          `UPDATE public.template_versions SET thumbnail_slot=$2,updated_at=clock_timestamp(),checksum=NULL
           WHERE id=$1 RETURNING *,${revision} AS revision`,[id,slot],
        );
        await audit(db,actor,"CONFIGURE_TEMPLATE_VERSION","template_version",id,
          {before:{thumbnailSlot:version.thumbnail_slot},after:{thumbnailSlot:slot,bundleIds}});
        return publicVersion(updated);
      });
    },
  };
}
