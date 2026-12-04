import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
import { ApiError, adminHttp } from "../src/lib/server/admin-api/http.mjs";
import { secureDatabase } from "../src/lib/server/admin-api/db.mjs";
import { createAdminRoutes } from "../src/lib/server/admin-api/routes.mjs";
import { createAssetApi } from "../src/lib/server/admin-api/assets.mjs";
import { createCatalogApi } from "../src/lib/server/admin-api/catalog.mjs";
import { createPackageInspector, createWorkflowApi } from "../src/lib/server/admin-api/workflow.mjs";
import { createVersionApi } from "../src/lib/server/admin-api/versions.mjs";
import { buckets } from "../src/lib/server/storage/config.mjs";
import { StorageError } from "../src/lib/server/storage/objects.mjs";
import { requireStorageAdmin } from "../src/lib/server/storage/postgres.mjs";
import { createUploadService } from "../src/lib/server/storage/sessions.mjs";
import { createTemplateDraftService } from "../src/lib/server/templates/drafts.mjs";
import { loadVersionSnapshot } from "../src/lib/server/templates/engine/package.mjs";
import { createTemplateEngine } from "../src/lib/server/templates/engine/service.mjs";

const admin="11111111-1111-4111-8111-111111111111";
const customer="22222222-2222-4222-8222-222222222222";
const unknown="33333333-3333-4333-8333-333333333333";
const origin="https://project.supabase.co";
const limits={maxFileBytes:64000,maxMediaBytes:100000,maxSections:8,maxFonts:2,maxImageWidth:100,maxImageHeight:100,sessionMinutes:30};

function testStorage() {
  const files=new Map();
  const read=(bucket,key) => files.get(bucket+"/"+key);
  return {
    put(bucket,key,bytes,mimeType){files.set(bucket+"/"+key,{bytes,mimeType});},
    async createSignedUploadUrl(path){return {url:origin+"/upload",token:"test",path};},
    async objectExists(bucket,path){return Boolean(read(bucket,path));},
    async createSignedDownloadUrl(bucket,path){return origin+"/"+bucket+"/"+path;},
    resolvePublicImageUrl(path){return origin+"/storage/v1/object/public/template-images/"+path;},
    async downloadObject(bucket,key){
      const found=read(bucket,key);
      if(!found) throw new StorageError("OBJECT_MISSING","File tidak tersedia.");
      return found;
    },
    async copyObject(bucket,key,file){
      if(read(bucket,key)) throw new StorageError("OBJECT_EXISTS","File sudah ada.");
      files.set(bucket+"/"+key,file);
    },
  };
}

test("admin API integration on PostgreSQL", async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  for(const filename of ["shadow-auth.sql","migrations/20261204000000_admin_foundation/migration.sql",
    "migrations/20261204010000_storage_lifecycle/migration.sql","migrations/20261204020000_template_engine_digests/migration.sql",
    "migrations/20261205000000_admin_editor_state/migration.sql"]){
    await db.exec(await readFile(new URL("../prisma/"+filename,import.meta.url),"utf8"));
  }
  for(const [actor,role] of [[admin,"SUPER_ADMIN"],[customer,"USER"]]){
    await db.query("INSERT INTO auth.users(id,email) VALUES ($1,'test@example.test')",[actor]);
    await db.query("INSERT INTO public.profiles(id,full_name,email,role) VALUES ($1,'Tester','test@example.test',$2)",[actor,role]);
  }

  const transact=work=>db.transaction(work);
  const secured=secureDatabase(transact);
  const storage=testStorage();
  const upload=createUploadService({transact,storage,limits});
  const deps={secured,storage,upload,limits};
  const catalog=createCatalogApi({secured,storage,drafts:createTemplateDraftService({transact,sessionMinutes:limits.sessionMinutes})});
  const assets=createAssetApi(deps);
  const workflow=createWorkflowApi({secured,assets,inspect:createPackageInspector({storage,limits,origin})});
  const engine=createTemplateEngine({storage,storageUrl:origin,limits,loadVersion:id=>loadVersionSnapshot(db,id),
    requireAdmin:actor=>requireStorageAdmin(db,actor)});
  let invalidated=0;
  const handler=adminHttp({
    allowedOrigin:()=>"https://admin.test",
    cookieToken:request=>request.headers.get("Cookie")==="temuaku-test-session=valid"?"staff.jwt.test":null,
    async authorize(token){
      if(token!=="staff.jwt.test"&&token!=="user.jwt.test"&&token!=="other.jwt.test") {
        throw new ApiError(401,"UNAUTHENTICATED","Sesi tidak valid.");
      }
      const actor=token.startsWith("staff")?admin:token.startsWith("user")?customer:unknown;
      await requireStorageAdmin(db,actor);
      return actor;
    },
    run:createAdminRoutes({catalog,assets,workflow,versions:createVersionApi(deps),engine,invalidateCatalog:()=>invalidated++}),
  });

  async function request(method,path,{token="staff.jwt.test",body,key,status=200,rawJson,cookie,requestOrigin}={}){
    const headers={};
    if(token) headers.Authorization="Bearer "+token;
    if(key) headers["Idempotency-Key"]=key;
    if(cookie) headers.Cookie=cookie;
    if(requestOrigin) headers.Origin=requestOrigin;
    if(body!==undefined||rawJson!==undefined) headers["Content-Type"]="application/json";
    const req=new Request("https://admin.test/api/admin/"+path,{method,headers,body:rawJson??(body===undefined?undefined:JSON.stringify(body))});
    const response=await handler(req,new URL(req.url).pathname.slice("/api/admin/".length).split("/"));
    const text=await response.text();
    assert.equal(response.status,status,method+" "+path+" replied "+text);
    assert.match(response.headers.get("X-Request-Id"),/^[a-f0-9-]+$/);
    assert.equal(response.headers.get("Cache-Control"),"private, no-store");
    return response.headers.get("Content-Type")?.startsWith("application/json") ? JSON.parse(text) : text;
  }

  let categoryId;
  let bundleId;
  let draft;
  let latest;
  await t.test("auth, malformed requests, bounds, list metadata, and real metrics",async()=>{
    assert.equal((await request("GET","dashboard",{token:null,status:401})).error.code,"UNAUTHENTICATED");
    assert.equal((await request("GET","dashboard",{token:"user.jwt.test",status:403})).error.code,"FORBIDDEN");
    const cookie="temuaku-test-session=valid";
    assert.equal((await request("GET","dashboard",{token:null,cookie})).data.templates,0);
    await request("POST","categories",{token:null,cookie,requestOrigin:"https://other.test",body:{},status:403});
    await request("POST","categories",{token:null,cookie,requestOrigin:"https://admin.test",body:{},status:422});
    await request("GET","dashboard",{token:"invalid.jwt.test",cookie,status:401});
    await request("GET","orders",{status:404});
    assert.equal((await request("POST","categories",{rawJson:"{broken",status:400})).error.code,"INVALID_JSON");
    await request("GET","categories?limit=101",{status:422});
    const cat=await request("POST","categories",{status:201,body:{name:"Modern",slug:"modern"}});
    categoryId=cat.data.id;
    await request("POST","categories",{status:201,body:{name:"Botanical",slug:"botanical"}});
    const {data,meta}=await request("GET","categories?page=1&limit=1&sort=name");
    assert.equal(data.length,1);
    assert.deepEqual(meta,{page:1,limit:1,total:2});
    assert.equal((await request("GET","dashboard")).data.unavailable.includes("revenue"),true);
    const bundle=await request("POST","bundles",{status:201,body:{name:"Basic",slug:"basic",description:"Paket",
      price:"9007199254740993",durationDays:7,activationWindowDays:7,maxPhotos:4,maxMusicSize:"4194304"}});
    bundleId=bundle.data.id;
    assert.equal(bundle.data.price,"9007199254740993");
    assert.equal((await request("GET","bundles")).data[0].price,"9007199254740993");
  });

  await t.test("creates a single draft, edits sections with an open upload, and scopes staging",async()=>{
    const metadata={name:"Ivory",categoryId,description:"Desain undangan"};
    draft=(await request("POST","templates",{key:"draft-1",body:metadata,status:201})).data;
    assert.equal((await request("POST","templates",{key:"draft-1",body:metadata,status:201})).data.template.id,draft.template.id);
    const amended=await request("PATCH","templates/"+draft.template.id,{body:{description:"Deskripsi baru"}});
    assert.equal(amended.data.name,"Ivory");
    await request("POST","templates",{key:"draft-2",body:{...metadata,userId:customer},status:422});
    const base="template-versions/"+draft.version.id;
    const cover=(await request("POST",base+"/sections",{status:201,body:{sectionKey:"cover",name:"Cover",type:"COVER",required:true}})).data;
    const close=(await request("POST",base+"/sections",{status:201,body:{sectionKey:"closing",name:"Penutup",type:"CLOSING"}})).data;
    await request("PATCH",base+"/sections/"+cover.id,{body:{enabled:false},status:422});
    await request("DELETE",base+"/sections/"+cover.id,{status:422});
    await request("PUT",base+"/sections/reorder",{body:{sectionIds:[close.id]},status:422});
    await request("PUT",base+"/sections/reorder",{body:{sectionIds:[cover.id,close.id]}});
    await request("POST",base+"/upload-url",{body:{sessionId:draft.uploadSession.id,kind:"image",slot:4,mimeType:"image/png",size:128},status:422});
    await request("POST",base+"/upload-url",{body:{sessionId:unknown,kind:"image",slot:1,mimeType:"image/png",size:128},status:404});
    await request("POST",base+"/upload-url",
      {body:{sessionId:draft.uploadSession.id,kind:"section",sectionKey:"unknown",mimeType:"text/html",size:128},status:404});
    const jpeg=await sharp({create:{width:8,height:8,channels:3,background:"#759534"}}).jpeg().toBuffer();
    const json={schemaVersion:2,name:"Ivory",stylesheet:"style.css",
      images:{maxSlots:3,thumbnailSlot:1,slots:[{slot:1,key:"image_1",filename:"image-01.webp"}]},
      sections:[{key:"cover",file:"sections/cover.html",order:2,required:true,enabled:true},
        {key:"closing",file:"sections/closing.html",order:1,required:false,enabled:true}],
      fields:[{key:"groom_name",type:"text",required:true}],components:[]};
    let selectedImagePath;
    for (const [info,source] of [
      [{kind:"section",sectionKey:"cover",mimeType:"text/html"},'<section><h1>{{groom_name}}</h1><img src="{{image_1}}" alt=""></section>'],
      [{kind:"section",sectionKey:"closing",mimeType:"text/html"},"<section>Selesai</section>"],
      [{kind:"css",mimeType:"text/css"},"section{color:#123}"],
      [{kind:"manifest",mimeType:"application/json"},JSON.stringify(json)],
      [{kind:"image",slot:1,mimeType:"image/jpeg"},jpeg],
    ]){
      const bytes=Buffer.from(source);
      const signed=await request("POST",base+"/upload-url",{body:{sessionId:draft.uploadSession.id,...info,size:bytes.length}});
      let stagePath=signed.data.path;
      if (info.kind==="image") {
        const replaced=await request("POST",base+"/upload-url",{
          body:{sessionId:draft.uploadSession.id,...info,size:bytes.length,replace:true},
        });
        assert.notEqual(replaced.data.path,stagePath);
        stagePath=replaced.data.path;
        selectedImagePath=stagePath;
      }
      storage.put(buckets.staging,stagePath,bytes,info.mimeType);
    }
    const resumed=(await request("GET",base+"/upload-session")).data;
    assert.equal(resumed.id,draft.uploadSession.id);
    assert.equal(resumed.objects.filter(item=>item.uploaded).length,5);
    assert.match(resumed.objects.find(item=>item.slot===1).previewUrl,/^https:\/\//);
    assert.equal(resumed.objects.find(item=>item.sectionKey==="cover").kind,"section");
    await request("PUT",base+"/sections/reorder",{body:{sectionIds:[close.id,cover.id]}});
    await request("PUT",base+"/images/1",{status:422,body:{sessionId:draft.uploadSession.id,stagingKey:"other/object.webp"}});
    await request("PUT",base+"/images/1",{body:{sessionId:draft.uploadSession.id,stagingKey:selectedImagePath}});
    await request("PUT",base+"/config",{body:{sessionId:draft.uploadSession.id,thumbnailSlot:1,bundleIds:[bundleId]}});
    const {data:[image]}=await request("GET",base+"/images");
    assert.equal(image.mimeType,"image/webp");
    assert.match(image.url,/\/template-images\//);
    assert.equal(Object.hasOwn(image,"objectKey"),false);
    assert.deepEqual((await request("GET",base+"/sections")).data.map(row=>row.sectionKey),["closing","cover"]);
    assert.equal((await request("GET",base+"/upload-session")).data.status,"COMPLETED");
    assert.equal((await request("GET","templates")).data[0].thumbnailUrl,image.url);
  });

  await t.test("validates and publishes with revision checks and immutable replay",async()=>{
    const base="template-versions/"+draft.version.id;
    const validated=(await request("POST",base+"/validate")).data;
    assert.deepEqual(validated.findings,[]);
    assert.equal(validated.version.status,"READY");
    await request("POST",base+"/publish",{body:{idempotencyKey:"stale",expectedRevision:"2000-01-01T00:00:00Z"},status:409});
    const body={idempotencyKey:"publish-1",expectedRevision:validated.version.revision};
    const [first,second]=await Promise.all([request("POST",base+"/publish",{body}),request("POST",base+"/publish",{body})]);
    assert.deepEqual(first,second);
    assert.equal(first.data.version.status,"PUBLISHED");
    assert.equal(first.data.currentVersionId,draft.version.id);
    await request("POST",base+"/sections",{body:{sectionKey:"new",name:"New",type:"CUSTOM"},status:409});
    const preview=await request("GET",base+"/preview?section=cover");
    assert.match(preview,/Aditya/);
    latest=first.data.currentVersionId;
  });

  await t.test("clones trusted assets to another draft and keeps the previous version pinned",async()=>{
    const path="templates/"+draft.template.id+"/versions";
    const input={version:2,baseVersionId:latest,releaseNotes:"Revisi"};
    const clone=(await request("POST",path,{body:input,status:201})).data;
    assert.notEqual(clone.id,latest);
    assert.equal(clone.thumbnailSlot,1);
    assert.deepEqual((await request("POST",path,{body:input,status:201})).data,clone);
    const results=await request("GET",path);
    assert.equal(results.meta.total,2);
    const validation=(await request("POST","template-versions/"+clone.id+"/validate")).data;
    assert.equal(validation.valid,true);
    await request("POST","template-versions/"+clone.id+"/publish",{body:{idempotencyKey:"publish-2",expectedRevision:validation.version.revision}});
    const reviewed=await request("GET",path);
    assert.equal(reviewed.data.find(row=>row.id===latest).status,"RETIRED");
    assert.equal(reviewed.data.find(row=>row.id===clone.id).status,"PUBLISHED");
    latest=clone.id;
  });

  await t.test("retries a failed storage job and filters audit logs",async()=>{
    const {rows:[failed]}=await db.query(
      `INSERT INTO public.storage_jobs(upload_session_id,job_type,bucket,object_key,status,retry_count)
       VALUES ($1,'DELETE_STAGE','template-staging',$2,'FAILED',8) RETURNING id`,
      [draft.uploadSession.id,draft.uploadSession.id+"/retry-fixture"],
    );
    assert.equal((await request("GET","storage/jobs?status=FAILED")).meta.total,1);
    const retried=await request("POST","storage/jobs/"+failed.id+"/retry",{body:{reason:"Uji retry"}});
    assert.equal(retried.data.status,"PENDING");
    assert.equal(retried.data.retryCount,0);
    await request("POST","storage/jobs/"+failed.id+"/retry",{body:{reason:"Already queued"},status:409});
    assert.equal((await request("GET","audit-logs?action=PUBLISH_TEMPLATE_VERSION")).meta.total,2);
    assert.ok(invalidated>=2);
  });

  await t.test("activates exactly seven templates and requires atomic replacement when archiving",async()=>{
    const templateIds=[draft.template.id];
    for(let index=1;index<=7;index++){
      const { rows: [fixture] }=await db.query("SELECT * FROM public.create_template_draft($1,$2,$3,$4,'Demo')",
        [admin,categoryId,"Fixture "+index,"fixture-"+index]);
      const id=fixture.version_id;
      await db.query(`INSERT INTO public.template_images(template_version_id,slot,name,bucket,object_key,mime_type,file_size,width,height,checksum)
        VALUES ($1,1,'Demo','template-images',$2,'image/webp',1,1,1,'fixture')`,[id,"fixture/"+id+".webp"]);
      await db.query(`UPDATE public.template_versions SET status='VALIDATING',thumbnail_slot=1,css_key='fixture.css',
                      manifest_key='fixture.json',manifest='{}',checksum='fixture' WHERE id=$1`,[id]);
      await db.query("UPDATE public.template_versions SET status='READY' WHERE id=$1",[id]);
      await db.query("UPDATE public.template_versions SET status='PUBLISHED',published_at=now() WHERE id=$1",[id]);
      await db.query("UPDATE public.templates SET status='PUBLISHED',current_version_id=$2,published_at=now() WHERE id=$1",[fixture.template_id,id]);
      templateIds.push(fixture.template_id);
    }
    const selection=templateIds.slice(0,7);
    await request("PUT","collection",{body:{templateIds:templateIds.slice(0,6)},status:422});
    const updated=await request("PUT","collection",{body:{templateIds:selection}});
    assert.equal(updated.data.templates.length,7);
    const retire="templates/"+draft.template.id+"/archive";
    assert.equal((await request("POST",retire,{body:{reason:"Uji"},status:409})).error.code,"COLLECTION_REPLACEMENT_REQUIRED");
    const replacement=templateIds.slice(1);
    await request("POST",retire,{body:{reason:"Uji pengganti",templateIds:replacement}});
    assert.deepEqual((await request("GET","collection")).data.templates.map(row=>row.id),replacement);
    const preserved=(await request("GET","templates/"+draft.template.id)).data;
    assert.equal(preserved.status,"ARCHIVED");
    assert.equal(preserved.versions.find(row=>row.id===latest).status,"PUBLISHED");
  });

  await t.test("PRD 07: editor state, version inspection, dependency checks, and session metadata",async()=>{
    const fresh=(await request("POST","templates",{key:"draft-editor",status:201,
      body:{name:"Sage",categoryId,description:"Draft editor"}})).data;
    const base="template-versions/"+fresh.version.id;
    assert.deepEqual((await request("GET",base+"/editor-state")).data,{thumbnailSlot:null,manifestText:null,updatedAt:null});
    const before=(await request("GET","templates/"+fresh.template.id)).data.versions[0].revision;
    await request("PUT",base+"/editor-state",{body:{thumbnailSlot:2}});
    const saved=(await request("PUT",base+"/editor-state",{body:{manifestText:'{"fields":[]}'}})).data;
    assert.equal(saved.thumbnailSlot,2);
    assert.equal(saved.manifestText,'{"fields":[]}');
    assert.equal((await request("GET","templates/"+fresh.template.id)).data.versions[0].revision,before);
    await request("PUT",base+"/editor-state",{body:{},status:422});
    await request("PUT",base+"/editor-state",{body:{thumbnailSlot:4},status:422});
    await request("PUT","template-versions/"+latest+"/editor-state",{body:{thumbnailSlot:1},status:409});
    await request("DELETE",base+"/images/2",{status:204});
    assert.equal((await request("GET",base+"/editor-state")).data.thumbnailSlot,null);

    const inspected=(await request("GET","template-versions/"+latest)).data;
    assert.equal(inspected.status,"PUBLISHED");
    assert.deepEqual(inspected.sections.map(row=>row.sectionKey),["closing","cover"]);
    assert.equal(inspected.images.length,1);
    assert.match(inspected.manifestKey,/manifest.json$/);

    const session=(await request("GET","storage/sessions/"+draft.uploadSession.id)).data;
    assert.equal(session.templateName,"Ivory");
    assert.equal(session.objects.length,5);
    assert.ok(session.objects.every(item=>item.kind&&item.key&&item.stagingKey&&item.mimeType));
    await request("GET","storage/sessions/"+unknown,{status:404});

    assert.equal((await request("DELETE","categories/"+categoryId,{body:{reason:"Uji"},status:409})).error.code,"CATEGORY_IN_USE");
    await request("DELETE","categories/"+categoryId,{body:{},status:422});
    const spare=(await request("POST","categories",{status:201,body:{name:"Sementara",slug:"sementara"}})).data;
    await request("DELETE","categories/"+spare.id,{body:{reason:"Tidak dipakai"},status:204});
    assert.equal((await request("GET","audit-logs?action=DELETE_CATEGORY")).data[0].reason,"Tidak dipakai");

    const {rows:[published]}=await db.query("SELECT id,name FROM public.templates WHERE status='PUBLISHED' ORDER BY name LIMIT 1");
    await request("PUT","templates/"+published.id+"/bundles",{body:{bundles:[{bundleId}]}});
    const stranded=await request("PATCH","bundles/"+bundleId,{body:{isActive:false},status:409});
    assert.equal(stranded.error.code,"BUNDLE_REQUIRED");
    assert.match(stranded.error.message,new RegExp(published.name));
    assert.equal((await request("DELETE","bundles/"+bundleId,{body:{reason:"Uji"},status:409})).error.code,"BUNDLE_IN_USE");
    const unused=(await request("POST","bundles",{status:201,body:{name:"Trial",slug:"trial",description:"Paket uji",
      price:"0",durationDays:1,activationWindowDays:1,maxPhotos:1,maxMusicSize:"1"}})).data;
    await request("PATCH","bundles/"+unused.id,{body:{isActive:false}});
    await request("DELETE","bundles/"+unused.id,{body:{reason:"Tidak dipakai"},status:204});

    const dashboard=(await request("GET","dashboard")).data;
    assert.equal(dashboard.collectionRequired,7);
    assert.equal(typeof dashboard.failedVersions,"number");
  });
});
