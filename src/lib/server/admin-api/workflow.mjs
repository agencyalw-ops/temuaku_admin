import { checksum } from "../storage/verify.mjs";
import { createPackageLoader, loadVersionSnapshot } from "../templates/engine/package.mjs";
import { EngineError, previewContext } from "../templates/engine/manifest.mjs";
import { renderDocument } from "../templates/engine/render.mjs";
import { ApiError } from "./http.mjs";
import { audit, draftVersion, lockCollection, publicVersion, revision, templateById, versionById } from "./db.mjs";

function finding(resource, code, message, item) {
  return { resource, code, message, ...(item && { item }) };
}

export function createPackageInspector({ storage, limits, origin }) {
  const load = createPackageLoader({ storage, limits, origin });
  return async function inspect(db, versionId) {
    const snapshot = await loadVersionSnapshot(db, versionId);
    const findings = [];
    if (!snapshot.css_key || !snapshot.css_checksum) findings.push(finding("css","CSS_REQUIRED","Upload CSS terlebih dahulu."));
    if (!snapshot.manifest_key || !snapshot.manifest_checksum || !snapshot.manifest) {
      findings.push(finding("manifest","MANIFEST_REQUIRED","Upload manifest v2 terlebih dahulu."));
    }
    if (!snapshot.sections.some(section=>section.enabled)) findings.push(finding("sections","SECTIONS_REQUIRED","Aktifkan minimal satu section."));
    for (const section of snapshot.sections) {
      if (section.enabled&&!section.checksum) findings.push(finding("sections","SECTION_FILE_REQUIRED","Upload HTML untuk section ini.",section.key));
    }
    // The thumbnail slot needs an image: the version's own or the template's photo folder (image_<slot>).
    if (!snapshot.thumbnail_slot || !(snapshot.images.some(image=>image.slot===snapshot.thumbnail_slot) ||
      (snapshot.folder_photos??[]).some(photo=>photo.role==="image_"+snapshot.thumbnail_slot))) {
      findings.push(finding("images","THUMBNAIL_REQUIRED","Pilih thumbnail dari slot gambar yang sudah terisi."));
    }
    if (findings.length) return { findings };
    try {
      const loaded = await load(snapshot);
      renderDocument(loaded,{origin,mode:"preview",hiddenSections:[],context:previewContext(loaded)});
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      return {findings:[finding("package",error.code,error.message)]};
    }
    return {findings, digest:checksum(Buffer.from(JSON.stringify({
      css:snapshot.css_checksum,manifest:snapshot.manifest_checksum,sections:snapshot.sections,
      images:snapshot.images,assets:snapshot.assets,thumbnail:snapshot.thumbnail_slot,
    })))};
  };
}

async function commercialFindings(db, template) {
  const {rows: [category]}=await db.query("SELECT is_active FROM public.categories WHERE id=$1 FOR SHARE",[template.category_id]);
  const {rows: offers}=await db.query(
    `SELECT b.id,b.is_active FROM public.template_bundles tb JOIN public.bundles b ON b.id=tb.bundle_id
     WHERE tb.template_id=$1 AND tb.is_active ORDER BY b.id FOR SHARE OF b,tb`,[template.id],
  );
  const findings=[];
  if(!category?.is_active) findings.push(finding("category","CATEGORY_UNAVAILABLE","Kategori template harus aktif."));
  if(!offers.length||offers.some(bundle=>!bundle.is_active)) findings.push(finding("bundles","BUNDLE_UNAVAILABLE","Tetapkan minimal satu paket aktif."));
  return findings;
}

async function publishReplay(db,actor,id,input) {
  const {rows:[event]}=await db.query(
    `SELECT resource_id,new_values FROM public.audit_logs WHERE actor_id=$1
     AND action='PUBLISH_TEMPLATE_VERSION' AND new_values->>'idempotencyKey'=$2
     ORDER BY created_at DESC LIMIT 1`,[actor,input.idempotencyKey],
  );
  if (!event) return null;
  if (event.resource_id!==id||event.new_values.expectedRevision!==input.expectedRevision) {
    throw new ApiError(409,"IDEMPOTENCY_CONFLICT","Idempotency key sudah dipakai untuk publikasi lain.");
  }
  return event.new_values.result;
}

export function createWorkflowApi({ secured, assets, inspect }) {
  return {
    async validate(actor,id,{sessionId}) {
      if(sessionId) await assets.finalizeSession(actor,id,sessionId);
      return secured(actor,async db=>{
        const {template}=await draftVersion(db,id);
        await db.query("UPDATE public.template_versions SET status='VALIDATING',updated_at=clock_timestamp() WHERE id=$1",[id]);
        const commercial=await commercialFindings(db,template);
        const inspected=await inspect(db,id);
        const findings=[...commercial,...inspected.findings];
        const ready=!findings.length;
        const {rows:[updated]}=await db.query(
          `UPDATE public.template_versions SET status=$2,checksum=$3,updated_at=clock_timestamp()
           WHERE id=$1 RETURNING *,${revision} AS revision`,[id,ready?"READY":"FAILED",ready?inspected.digest:null],
        );
        await audit(db,actor,"VALIDATE_TEMPLATE_VERSION","template_version",id,{after:{status:updated.status,findings}});
        return {valid:ready,version:publicVersion(updated),findings};
      });
    },

    async publish(actor,id,input) {
      // Lookup the original committed result before doing any work, so a network retry stays idempotent.
      const previous=await secured(actor,db=>publishReplay(db,actor,id,input));
      if(previous) return previous;
      if(input.sessionId) await assets.finalizeSession(actor,id,input.sessionId);
      return secured(actor,async db=>{
        await lockCollection(db);
        const duplicate=await publishReplay(db,actor,id,input);
        if(duplicate) return duplicate;
        const link=await versionById(db,id);
        const template=await templateById(db,link.template_id,true);
        const version=await versionById(db,id,true);
        if(version.revision!==input.expectedRevision) {
          throw new ApiError(409,"REVISION_CONFLICT","Versi berubah. Muat ulang dan validasi lagi.");
        }
        if(version.status!=="READY"||!version.checksum||["ARCHIVED","REMOVED"].includes(template.status)) {
          throw new ApiError(409,"VERSION_NOT_READY","Versi harus tervalidasi dan tersedia untuk diterbitkan.");
        }
        const { rows: active }=await db.query(
          "SELECT id FROM public.upload_sessions WHERE template_version_id=$1 AND status IN ('OPEN','FINALIZING') AND expires_at>clock_timestamp()",[id],
        );
        if(active.length) throw new ApiError(409,"SESSION_ACTIVE","Selesaikan sesi upload sebelum menerbitkan.");
        const commercial=await commercialFindings(db,template);
        const verified=await inspect(db,id);
        if (commercial.length||verified.findings.length) {
          const problems=[...commercial,...verified.findings];
          const fields={};
          for (const entry of problems) {
            const key=entry.item?entry.resource+"."+entry.item:entry.resource;
            fields[key]=fields[key]?fields[key]+" "+entry.message:entry.message;
          }
          throw new ApiError(422,"VALIDATION_FAILED","Template belum bisa diterbitkan.",fields);
        }
        if(verified.digest!==version.checksum) throw new ApiError(409,"REVISION_CONFLICT","Isi versi berubah. Validasi ulang.");

        const { rows: [published] }=await db.query(
          `UPDATE public.template_versions SET status='PUBLISHED',published_at=clock_timestamp(),updated_at=clock_timestamp()
           WHERE id=$1 RETURNING *,${revision} AS revision`,[id],
        );
        await db.query(
          `UPDATE public.templates SET current_version_id=$2,status='PUBLISHED',
           published_at=coalesce(published_at,clock_timestamp()),updated_at=clock_timestamp() WHERE id=$1`,[template.id,id],
        );
        if(template.current_version_id&&template.current_version_id!==id) {
          await db.query("UPDATE public.template_versions SET status='RETIRED',updated_at=clock_timestamp() WHERE id=$1 AND status='PUBLISHED'",
            [template.current_version_id]);
        }
        const result={templateId:template.id,currentVersionId:id,version:publicVersion(published)};
        await audit(db,actor,"PUBLISH_TEMPLATE_VERSION","template_version",id,{before:{currentVersionId:template.current_version_id},
          after:{idempotencyKey:input.idempotencyKey,expectedRevision:input.expectedRevision,result}});
        return result;
      });
    },
  };
}
