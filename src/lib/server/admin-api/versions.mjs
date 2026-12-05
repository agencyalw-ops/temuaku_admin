import { buckets } from "../storage/config.mjs";
import { planObject } from "../storage/objects.mjs";
import { lockUpload } from "../storage/postgres.mjs";
import { openDraftUploadSession } from "../storage/session-records.mjs";
import { checksum, promoteObject } from "../storage/verify.mjs";
import { loadVersionSnapshot, sampleFieldOf } from "../templates/engine/package.mjs";
import { ApiError } from "./http.mjs";
import { audit, lockCollection, publicVersion, templateById, versionById } from "./db.mjs";

function cloneFiles(source) {
  const prefix=source.template_id+"/"+source.version+"/";
  const files=[];
  function add(input,bucket,key,digest) {
    if (!key) return;
    if (!digest || !key.startsWith(prefix) || ![buckets.files,buckets.images].includes(bucket)) {
      throw new ApiError(422,"BASE_VERSION_UNVERIFIED","Versi sumber berisi objek yang belum tervalidasi.");
    }
    files.push({input:{...input,size:0},source:{bucket,key,checksum:digest}});
  }
  add({kind:"css",mimeType:"text/css"},buckets.files,source.css_key,source.css_checksum);
  add({kind:"manifest",mimeType:"application/json"},buckets.files,source.manifest_key,source.manifest_checksum);
  for (const section of source.sections) if (section.checksum) {
    add({kind:"section",mimeType:"text/html",section:{sectionKey:section.key,name:section.name,
      sectionType:section.type,sortOrder:section.order,required:section.required,enabled:section.enabled}},
    buckets.files,section.file,section.checksum);
  }
  for (const image of source.images) add({kind:"image",slot:image.slot,mimeType:image.mime},image.bucket,image.key,image.checksum);
  for (const asset of source.assets.filter(item=>item.type==="SAMPLE_PHOTO")) {
    const field=sampleFieldOf(asset,prefix);
    if (!field || asset.mime!=="image/webp") throw new ApiError(422,"BASE_VERSION_UNVERIFIED","Foto contoh versi sumber tidak valid.");
    add({kind:"sample",field,mimeType:asset.mime},asset.bucket,asset.key,asset.checksum);
  }
  for (const font of source.assets.filter(item=>item.type!=="SAMPLE_PHOTO")) {
    const name=font.key.slice(prefix.length).match(/^assets\/([a-z0-9-]+)\.woff2$/)?.[1];
    if (!name || font.mime!=="font/woff2") throw new ApiError(422,"BASE_VERSION_UNVERIFIED","Font versi sumber tidak valid.");
    add({kind:"font",name,mimeType:font.mime},font.bucket,font.key,font.checksum);
  }
  return files;
}

async function copySectionRows(db, source, target) {
  await db.query(
    `INSERT INTO public.template_sections (template_version_id,section_key,name,section_type,html_key,sort_order,is_required,is_enabled)
     SELECT $2::uuid,section_key,name,section_type,$3::text || '/sections/' || section_key || '.html',sort_order,is_required,is_enabled
     FROM public.template_sections WHERE template_version_id=$1 ORDER BY sort_order`,
    [source.id,target.id,target.template_id+"/"+target.version],
  );
}

async function completeClone({ secured, storage, upload, limits },actor,target,details) {
  const sessionId=details.sessionId;
  if (!sessionId) return;

  await secured(actor,async db=>{
    const {session,version}=await lockUpload(db,sessionId,actor);
    if (version.id!==target.id) throw new ApiError(404,"SESSION_NOT_FOUND","Sesi penyalinan tidak ditemukan.");
    if (session.status==="COMPLETED" || session.status==="FINALIZING") return;
    if (session.status!=="OPEN" || session.expired || version.status!=="DRAFT") {
      throw new ApiError(409,"SESSION_NOT_EDITABLE","Sesi penyalinan telah berakhir. Buat draft versi baru.");
    }
    for (const item of session.planned_objects) {
      const source=item.source;
      if (!source) throw new ApiError(409,"CLONE_IN_PROGRESS","Sesi ini dikhususkan untuk penyalinan.");
      const file=await storage.downloadObject(source.bucket,source.key,limits.maxFileBytes);
      const digest=checksum(file.bytes);
      if (digest!==source.checksum||file.mimeType?.split(";")[0].trim().toLowerCase()!==item.input.mimeType) {
        throw new ApiError(422,"BASE_VERSION_UNVERIFIED","Isi objek versi sumber berubah.");
      }
      item.input.size=file.bytes.length;
      await promoteObject(storage,{bucket:buckets.staging,key:item.stagingKey},
        {bytes:file.bytes,mimeType:item.input.mimeType,checksum:digest},limits.maxFileBytes);
    }
    await db.query("UPDATE public.upload_sessions SET planned_objects=$2::jsonb,updated_at=clock_timestamp() WHERE id=$1",
      [sessionId,JSON.stringify(session.planned_objects)]);
  });

  await upload.finalizeUploadSession(actor,sessionId,{versionId:target.id});
  await secured(actor,async db=>{
    await lockCollection(db);
    const version=await versionById(db,target.id,true);
    const {rows: logged}=await db.query(
      "SELECT id FROM public.audit_logs WHERE action='CLONE_ASSETS_READY' AND resource_type='template_version' AND resource_id=$1",
      [target.id],
    );
    if (logged.length) return;
    if (version.status!=="DRAFT") throw new ApiError(409,"VERSION_NOT_DRAFT","Konfigurasi hasil salin berubah.");
    if (details.thumbnailSlot!==null) {
      await db.query("UPDATE public.template_versions SET thumbnail_slot=$2,updated_at=clock_timestamp() WHERE id=$1",
        [target.id,details.thumbnailSlot]);
    }
    await audit(db,actor,"CLONE_ASSETS_READY","template_version",target.id,{after:{sessionId,thumbnailSlot:details.thumbnailSlot}});
  });
}

export function createVersionApi(dependencies) {
  const {secured,limits}=dependencies;
  return {
    async createVersion(actor,templateId,input) {
      const result=await secured(actor,async db=>{
        await lockCollection(db);
        const template=await templateById(db,templateId,true);
        if (["ARCHIVED","REMOVED"].includes(template.status)) throw new ApiError(409,"TEMPLATE_NOT_EDITABLE","Template tidak dapat diubah.");
        const {rows:[current]}=await db.query(
          "SELECT id FROM public.template_versions WHERE template_id=$1 AND version=$2",[templateId,input.version],
        );
        if (current) {
          if (!input.baseVersionId) throw new ApiError(409,"VERSION_EXISTS","Nomor versi sudah digunakan.");
          const {rows:[retry]}=await db.query(
            `SELECT new_values FROM public.audit_logs WHERE resource_id=$1 AND actor_id=$2
             AND resource_type='template_version' AND action='CLONE_TEMPLATE_VERSION'`,[current.id,actor],
          );
          if (!retry||retry.new_values.baseVersionId!==input.baseVersionId||retry.new_values.releaseNotes!==(input.releaseNotes??null)) {
            throw new ApiError(409,"VERSION_EXISTS","Nomor versi sudah digunakan untuk permintaan lain.");
          }
          return {target:current,details:retry.new_values};
        }

        let source;
        if(input.baseVersionId) {
          const base=await versionById(db,input.baseVersionId,true);
          if(base.template_id!==templateId) throw new ApiError(404,"VERSION_NOT_FOUND","Versi sumber tidak ditemukan untuk template ini.");
          if(base.status==="VALIDATING") throw new ApiError(409,"VERSION_VALIDATING","Tunggu validasi versi sumber selesai.");
          source=await loadVersionSnapshot(db,base.id);
          const {rows:[types]}=await db.query(
            "SELECT coalesce(jsonb_object_agg(section_key,section_type),'{}'::jsonb) AS types FROM public.template_sections WHERE template_version_id=$1",
            [source.id],
          );
          source.sections.forEach(section=>{section.type=types.types[section.key];});
        }

        const { rows: [target] }=await db.query(
          `INSERT INTO public.template_versions (template_id,version,created_by,release_notes)
           VALUES ($1,$2,$3,$4) RETURNING id,template_id,version,status`,[templateId,input.version,actor,input.releaseNotes??null],
        );
        if (!source) {
          await audit(db,actor,"CREATE_TEMPLATE_VERSION","template_version",target.id,{after:{templateId,version:input.version}});
          return {target,details:null};
        }
        await copySectionRows(db,source,target);
        const files=cloneFiles(source);
        let sessionId=null;
        if(files.length) {
          const session=await openDraftUploadSession(db,target,actor,"clone:"+templateId+":"+input.version,limits.sessionMinutes);
          const planned=files.map(({input:objectInput,source:sourceObject})=>({
            ...planObject(session,target,objectInput),source:sourceObject,reapAfter:new Date().toISOString(),
          }));
          await db.query("UPDATE public.upload_sessions SET planned_objects=$2::jsonb WHERE id=$1",[session.id,JSON.stringify(planned)]);
          sessionId=session.id;
        }
        const details={baseVersionId:source.id,sessionId,releaseNotes:input.releaseNotes??null,thumbnailSlot:source.thumbnail_slot};
        await audit(db,actor,"CLONE_TEMPLATE_VERSION","template_version",target.id,{after:details});
        return {target,details};
      });

      if (result.details) await completeClone(dependencies,actor,result.target,result.details);
      return secured(actor,async db=>publicVersion(await versionById(db,result.target.id)));
    },
  };
}
