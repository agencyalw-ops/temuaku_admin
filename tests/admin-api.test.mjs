import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
import { ApiError, adminHttp } from "../src/lib/server/admin-api/http.mjs";
import { secureDatabase } from "../src/lib/server/admin-api/db.mjs";
import { createAdminRoutes } from "../src/lib/server/admin-api/routes.mjs";
import { createVoucherApi } from "../src/lib/server/admin-api/vouchers.mjs";
import { createBusinessApi } from "../src/lib/server/admin-api/business.mjs";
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
    async deleteObject(bucket,key){files.delete(bucket+"/"+key);},
    keys(){return [...files.keys()];},
  };
}

test("admin API integration on PostgreSQL", async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  for(const filename of ["shadow-auth.sql","migrations/20261204000000_admin_foundation/migration.sql",
    "migrations/20261204010000_storage_lifecycle/migration.sql","migrations/20261204020000_template_engine_digests/migration.sql",
    "migrations/20261205000000_admin_editor_state/migration.sql","migrations/20261206000000_business_operations/migration.sql",
    "migrations/20261207000000_business_policies/migration.sql","migrations/20261208000000_voucher_checkout/migration.sql",
    "migrations/20261209000000_admin_operations/migration.sql",
  "migrations/20261210000000_security_hardening/migration.sql", "migrations/20261211000000_user_accounts/migration.sql", "migrations/20261212000000_user_backend_schema/migration.sql", "migrations/20261213000000_user_publication/migration.sql", "migrations/20261214000000_template_preview_shots/migration.sql", "migrations/20261215000000_template_sample_photos/migration.sql", "migrations/20261216000000_mobile_featured/migration.sql", "migrations/20261217000000_profile_phone/migration.sql", "migrations/20261218000000_cart_and_retry/migration.sql",
    "migrations/20261219000000_assisted_orders/migration.sql", "migrations/20261220000000_manual_order_media/migration.sql",
    "migrations/20261221000000_manual_order_quick_publish/migration.sql", "migrations/20261222000000_preview_shot_variants/migration.sql",
    "migrations/20261223000000_photo_library/migration.sql"]){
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
    run:createAdminRoutes({catalog,assets,workflow,versions:createVersionApi(deps),vouchers:createVoucherApi({secured}),business:createBusinessApi({secured}),engine,invalidateCatalog:()=>invalidated++}),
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
    await request("GET","reports",{status:404});
    assert.equal((await request("POST","categories",{rawJson:"{broken",status:400})).error.code,"INVALID_JSON");
    await request("GET","categories?limit=101",{status:422});
    const cat=await request("POST","categories",{status:201,body:{name:"Modern",slug:"modern"}});
    categoryId=cat.data.id;
    await request("POST","categories",{status:201,body:{name:"Botanical",slug:"botanical"}});
    const {data,meta}=await request("GET","categories?page=1&limit=1&sort=name");
    assert.equal(data.length,1);
    assert.deepEqual(meta,{page:1,limit:1,total:2});
    const overview=(await request("GET","dashboard")).data;
    assert.deepEqual([overview.unavailable.includes("revenue"),overview.business.revenue,overview.business.paidOrders],[false,"0",0]);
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
      fields:[{key:"groom_name",type:"text",required:true},{key:"groom_photo",type:"image",required:false,label:"Foto mempelai pria"},
        {key:"bride_photo",type:"image",required:false}],components:[]};
    await request("POST",base+"/upload-url",{body:{sessionId:draft.uploadSession.id,kind:"sample",field:"Bad-Field",mimeType:"image/jpeg",size:128},status:422});
    await request("POST",base+"/upload-url",{body:{sessionId:draft.uploadSession.id,kind:"sample",field:"groom_photo",mimeType:"font/woff2",size:128},status:422});
    let selectedImagePath;
    for (const [info,source] of [
      [{kind:"section",sectionKey:"cover",mimeType:"text/html"},
        '<section><h1>{{groom_name}}</h1><img src="{{image_1}}" alt=""><img src="{{groom_photo}}" alt="Pria"><img src="{{bride_photo}}" alt="Wanita"></section>'],
      [{kind:"section",sectionKey:"closing",mimeType:"text/html"},"<section>Selesai</section>"],
      [{kind:"css",mimeType:"text/css"},"section{color:#123}"],
      [{kind:"manifest",mimeType:"application/json"},JSON.stringify(json)],
      [{kind:"image",slot:1,mimeType:"image/jpeg"},jpeg],
      [{kind:"sample",field:"groom_photo",mimeType:"image/jpeg"},jpeg],
      [{kind:"sample",field:"bride_photo",mimeType:"image/jpeg"},jpeg],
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
    assert.equal(resumed.objects.filter(item=>item.uploaded).length,7);
    assert.match(resumed.objects.find(item=>item.field==="groom_photo").previewUrl,/^https:\/\//);
    // Removing a staged sample photo drops it from the session before anything is finalized.
    await request("DELETE",base+"/samples/bride_photo",{status:204});
    await request("DELETE",base+"/samples/Bad-Field",{status:422});
    assert.deepEqual((await request("GET",base+"/upload-session")).data.objects.filter(item=>item.kind==="sample").map(item=>item.field),["groom_photo"]);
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
    const {data:samples}=await request("GET",base+"/samples");
    assert.deepEqual(samples.map(row=>row.field),["groom_photo"]);
    assert.match(samples[0].url,/\/template-images\/.+\/samples\/groom_photo\.webp$/);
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
    // Preview: the sample photo fills groom_photo; bride_photo has no sample and is hidden instead of broken.
    assert.match(preview,/samples\/groom_photo\.webp/);
    assert.match(preview,/<img hidden="" alt="Wanita">/);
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
    assert.deepEqual((await request("GET","template-versions/"+clone.id+"/samples")).data.map(row=>row.field),["groom_photo"]);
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

  await t.test("PRD 07: editor state, version inspection, dependency checks, and session metadata",async sub=>{
    // The upload flow above used most of this minute's mutation budget; start a fresh rate-limit window.
    sub.mock.timers.enable({apis:["Date"],now:Date.now()+61_000});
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
    assert.equal(session.objects.length,6);
    assert.deepEqual(inspected.assets.map(row=>row.assetType),["SAMPLE_PHOTO"]);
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

  await t.test("vouchers: admin creates NATAL34, validates terms, and keeps redeemed history",async sub=>{
    // Earlier subtests used this minute's mutation budget; start a fresh rate-limit window.
    sub.mock.timers.enable({apis:["Date"],now:Date.now()+122_000});
    const shift=days=>new Date(Date.now()+days*86400000).toISOString();
    const body={code:" natal34 ",description:"Diskon Natal 34%",discountType:"PERCENT",value:"34",
      validFrom:shift(1),validUntil:shift(8),usageLimit:100,perUserLimit:1,eligibility:{orderTypes:["PURCHASE"]}};
    const natal=(await request("POST","vouchers",{status:201,body})).data;
    assert.deepEqual([natal.code,natal.value,natal.state,natal.isActive,natal.used,natal.minPurchase],["NATAL34","34","SCHEDULED",true,0,"0"]);
    assert.equal((await request("POST","vouchers",{status:409,body})).error.code,"VOUCHER_CODE_TAKEN");
    const tooMuch=await request("POST","vouchers",{status:422,body:{...body,code:"BESAR",value:"150"}});
    assert.equal(tooMuch.error.code,"INVALID_VOUCHER");
    assert.ok(tooMuch.error.fields.value);
    assert.ok((await request("POST","vouchers",{status:422,body:{...body,code:"MUNDUR",validUntil:shift(0)}})).error.fields.validUntil);
    assert.ok((await request("POST","vouchers",{status:422,body:{...body,code:"KUOTA",usageLimit:1,perUserLimit:2}})).error.fields.perUserLimit);
    await request("POST","vouchers",{status:422,body:{...body,code:"ASING",eligibility:{bundleIds:[unknown]}}});
    await request("POST","vouchers",{status:422,body:{...body,code:"X"}});
    await request("POST","vouchers",{status:422,body:{...body,code:"JENIS",eligibility:{orderTypes:["GIFT"]}}});

    assert.equal((await request("GET","vouchers?search=natal")).meta.total,1);
    assert.equal((await request("GET","vouchers?state=SCHEDULED")).data[0].id,natal.id);
    const live=(await request("PATCH","vouchers/"+natal.id,{body:{validFrom:shift(-1),value:"35"}})).data;
    assert.deepEqual([live.state,live.value],["ACTIVE","35"]);
    await request("PATCH","vouchers/"+natal.id,{status:422,body:{validUntil:shift(-2)}});
    const changed=(await request("GET","audit-logs?action=UPDATE_VOUCHER")).data[0];
    assert.deepEqual([changed.previousValues.value,changed.newValues.value],["34","35"]);

    const cut=(await request("POST","vouchers",{status:201,body:{code:"POTONG10",discountType:"FIXED",value:"10000",
      validFrom:shift(-1),validUntil:shift(30),usageLimit:1}})).data;
    const {rows:[sale]}=await db.query("SELECT current_version_id FROM public.templates WHERE status='PUBLISHED' ORDER BY name LIMIT 1");
    const {rows:[order]}=await db.query(`INSERT INTO public.orders (merchant_order_ref,user_id,order_type,template_version_id,bundle_id,price_snapshot,
        discount_idr,amount_idr,duration_snapshot,activation_window_snapshot,max_photos_snapshot,max_music_size_snapshot,template_name_snapshot,bundle_name_snapshot)
      VALUES ('TMK-API-1',$1,'PURCHASE',$2,$3,99000,10000,89000,7,7,4,0,'Uji','Basic') RETURNING id`,[customer,sale.current_version_id,bundleId]);
    await db.query("INSERT INTO public.voucher_redemptions (voucher_id,user_id,order_id,amount) VALUES ($1,$2,$3,10000)",[cut.id,customer,order.id]);
    const detail=(await request("GET","vouchers/"+cut.id)).data;
    assert.deepEqual([detail.used,detail.state,detail.redemptions[0].orderRef,detail.redemptions[0].discount],[1,"EXHAUSTED","TMK-API-1","10000"]);
    assert.equal((await request("PATCH","vouchers/"+cut.id,{status:409,body:{code:"POTONG11"}})).error.code,"VOUCHER_REDEEMED");
    assert.equal((await request("DELETE","vouchers/"+cut.id,{status:409,body:{reason:"Uji"}})).error.code,"VOUCHER_REDEEMED");
    assert.equal((await request("PATCH","vouchers/"+cut.id,{body:{isActive:false}})).data.state,"INACTIVE");
    await db.query("UPDATE public.orders SET status='EXPIRED' WHERE id=$1",[order.id]);
    assert.equal((await request("GET","vouchers/"+cut.id)).data.used,0);

    await request("DELETE","vouchers/"+natal.id,{status:422,body:{}});
    await request("DELETE","vouchers/"+natal.id,{status:204,body:{reason:"Promo dibatalkan"}});
    await request("GET","vouchers/"+natal.id,{status:404});
    assert.equal((await request("GET","audit-logs?action=DELETE_VOUCHER")).data[0].reason,"Promo dibatalkan");
    await request("GET","vouchers",{token:"user.jwt.test",status:403});
  });

  await t.test("operations: orders, payments, invitations, refund review and activation extension",async sub=>{
    sub.mock.timers.enable({apis:["Date"],now:Date.now()+122_000});
    const {rows:[sale]}=await db.query(`SELECT t.current_version_id AS id FROM public.templates t
      JOIN public.template_bundles tb ON tb.template_id=t.id AND tb.bundle_id=$1 AND tb.is_active WHERE t.status='PUBLISHED' LIMIT 1`,[bundleId]);
    const buy=async reference=>{
      const {rows:[order]}=await db.query("SELECT public.create_order($1,'PURCHASE',$2,$3,$4) AS id",[customer,reference,sale.id,bundleId]);
      await db.query("SELECT * FROM public.confirm_order_payment($1,$2,'qris','settlement',(SELECT amount_idr FROM public.orders WHERE id=$1))",
        [order.id,"MT-"+reference]);
      return order.id;
    };
    const first=await buy("TMK-ADM-1");
    const second=await buy("TMK-ADM-2");

    assert.ok((await request("GET","orders?status=PAID")).data.some(row=>row.id===first));
    assert.equal((await request("GET","orders?search=TMK-ADM-1")).meta.total,1);
    await request("GET","orders?status=UNKNOWN",{status:422});
    const detail=(await request("GET","orders/"+first)).data;
    assert.deepEqual([detail.status,detail.customerEmail,detail.payments[0].status,detail.invitation.status,detail.extensionPending],
      ["PAID","test@example.test","VERIFIED","DRAFT",false]);
    assert.equal(detail.refundEligibleAmount,String(BigInt(detail.amount)*4n/5n/1000n*1000n));
    await request("GET","orders/"+unknown,{status:404});
    assert.equal((await request("POST","orders/"+first+"/apply-extension",{body:{reason:"Uji"},status:409})).error.code,"EXTENSION_NOT_PAID");
    assert.ok((await request("GET","payments?status=VERIFIED")).data.some(row=>row.orderId===first&&row.transactionId==="MT-TMK-ADM-1"));

    // Cart-first PRD v1.2 §10: every order of a "Bayar ulang" chain shows the whole chain and its Snap attempts (no tokens).
    const open=async reference=>(await db.query("SELECT public.create_order($1,'PURCHASE',$2,$3,$4) AS id",[customer,reference,sale.id,bundleId])).rows[0].id;
    const chainA=await open("TMK-ADM-R1");
    await db.query("UPDATE public.orders SET status='CANCELLED' WHERE id=$1",[chainA]);
    const chainB=await open("TMK-ADM-R2");
    await db.query("INSERT INTO public.order_origins (order_id,retry_of_order_id) VALUES ($1,$2)",[chainB,chainA]);
    await db.query(`INSERT INTO public.payment_attempts (order_id,attempt_number,attempt_ref,amount_idr,expires_at,snap_token,status)
      VALUES ($1,1,'TMK-ADM-R2-1',1000,now(),'secret-snap-token','EXPIRED')`,[chainB]);
    await db.query("UPDATE public.orders SET status='EXPIRED' WHERE id=$1",[chainB]);
    const chainC=await open("TMK-ADM-R3");
    await db.query("INSERT INTO public.order_origins (order_id,retry_of_order_id) VALUES ($1,$2)",[chainC,chainB]);
    await db.query("UPDATE public.orders SET status='CANCELLED' WHERE id=$1",[chainC]);
    const middle=(await request("GET","orders/"+chainB)).data;
    assert.deepEqual(middle.retryChain.map(row=>[row.reference,row.current]),[["TMK-ADM-R1",false],["TMK-ADM-R2",true],["TMK-ADM-R3",false]]);
    assert.deepEqual([middle.fromCart,middle.attempts.map(row=>[row.reference,row.status])],[false,[["TMK-ADM-R2-1","EXPIRED"]]]);
    assert.ok(!JSON.stringify(middle).includes("secret-snap-token"));
    assert.deepEqual((await request("GET","orders/"+chainC)).data.retryChain.map(row=>row.reference),["TMK-ADM-R1","TMK-ADM-R2","TMK-ADM-R3"]);
    assert.deepEqual((await request("GET","orders/"+first)).data.retryChain,[]);

    // Customers: who bought which template, with orders and the invitation each purchase granted.
    const buyers=(await request("GET","customers?buyer=true&search=test@example")).data;
    const buyer=buyers.find(row=>row.id===customer);
    assert.ok(buyer.purchases>=2);
    assert.ok(buyer.templates.length>=1);
    assert.equal(BigInt(buyer.totalPaid)>0n,true);
    assert.equal((await request("GET","customers?buyer=false")).data.some(row=>row.id===customer),false);
    assert.equal((await request("GET","customers")).data.some(row=>row.email===undefined||row.role),false);
    await request("GET","customers?status=ADMIN",{status:422});
    const profile=(await request("GET","customers/"+customer)).data;
    const bought=profile.purchases.find(row=>row.id===first);
    assert.deepEqual([bought.status,bought.invitation.status,bought.invitation.id],["PAID","DRAFT",detail.invitation.id]);
    assert.ok(profile.orders.some(row=>row.id===second));
    await request("GET","customers/"+unknown,{status:404});
    await request("GET","customers",{token:"user.jwt.test",status:403});

    const invitation=detail.invitation;
    assert.equal((await request("GET","invitations?status=DRAFT")).data.some(row=>row.id===invitation.id),true);
    const before=(await request("GET","invitations/"+invitation.id)).data;
    assert.deepEqual([before.canExtendActivation,before.orders.length,before.media.photos],[true,1,0]);
    assert.equal(before.publicUrl,null,"a draft has no public link");
    await request("POST","invitations/"+invitation.id+"/activation-deadline",{body:{deadline:new Date().toISOString()},status:422});
    const early=await request("POST","invitations/"+invitation.id+"/activation-deadline",
      {body:{deadline:new Date(Date.parse(before.activationDeadline)-86400000).toISOString(),reason:"Uji"},status:422});
    assert.equal(early.error.code,"INVALID_DEADLINE");
    const later=new Date(Date.parse(before.activationDeadline)+30*86400000).toISOString();
    const extended=(await request("POST","invitations/"+invitation.id+"/activation-deadline",{body:{deadline:later,reason:"Pelanggan sakit"}})).data;
    assert.equal(new Date(extended.activationDeadline).toISOString(),later);
    assert.equal((await request("GET","audit-logs?action=EXTEND_ACTIVATION_DEADLINE")).data[0].reason,"Pelanggan sakit");

    const {rows:[asked]}=await db.query("SELECT public.request_refund($1,$2,'Acara batal') AS id",[first,customer]);
    const {rows:[declined]}=await db.query("SELECT public.request_refund($1,$2,'Salah pilih') AS id",[second,customer]);
    const listed=(await request("GET","refunds?status=REQUESTED")).data;
    assert.deepEqual(listed.map(row=>row.orderRef).sort(),["TMK-ADM-1","TMK-ADM-2"]);
    const refund=(await request("GET","refunds/"+asked.id)).data;
    assert.equal(refund.requestedAmount,detail.refundEligibleAmount);
    const tooMuch=await request("POST","refunds/"+asked.id+"/review",{body:{approve:true,amount:String(BigInt(refund.requestedAmount)+1n),reason:"Uji"},status:422});
    assert.equal(tooMuch.error.code,"INVALID_AMOUNT");
    await request("POST","refunds/"+asked.id+"/review",{body:{approve:true},status:422});
    const approved=(await request("POST","refunds/"+asked.id+"/review",{body:{approve:true,reason:"Sebelum publikasi"}})).data;
    assert.deepEqual([approved.status,approved.approvedAmount,approved.reviewerEmail],["APPROVED",refund.requestedAmount,"test@example.test"]);
    assert.equal((await request("POST","refunds/"+asked.id+"/review",{body:{approve:false,reason:"Lagi"},status:409})).error.code,"REFUND_REVIEWED");
    await request("POST","refunds/"+declined.id+"/review",{body:{approve:false,amount:"1000",reason:"Uji"},status:422});
    assert.equal((await request("POST","refunds/"+declined.id+"/review",{body:{approve:false,reason:"Di luar kebijakan"}})).data.status,"REJECTED");
    assert.equal((await request("GET","audit-logs?action=APPROVE_REFUND")).data[0].resourceId,asked.id);

    const metrics=(await request("GET","dashboard")).data.business;
    assert.ok(metrics.paidOrders>=2);
    assert.equal(metrics.pendingRefunds,0);
    assert.deepEqual(metrics.manualOrders,{unpaid:0,inProduction:0,inReview:0});
    assert.equal(BigInt(metrics.revenue)>=BigInt(detail.amount)*2n,true);
    await request("GET","refunds",{token:"user.jwt.test",status:403});
  });

  await t.test("single-file import: one HTML+CSS file becomes a valid, previewable draft once images are added",async sub=>{
    sub.mock.timers.enable({apis:["Date"],now:Date.now()+183_000});
    const created=(await request("POST","templates",{key:"import-1",body:{name:"Senja",categoryId,description:"Impor satu file"},status:201})).data;
    const base="template-versions/"+created.version.id;
    const sessionId=created.uploadSession.id;
    const html=`<!doctype html><html><head><title>Senja</title><style>.senja{padding:2rem;background:url(bg.jpg)} .senja h1{color:#734}</style></head><body>
      <section data-section="cover" class="senja"><img alt="Sampul"><h1>{{groom_name}} &amp; {{bride_name}}</h1>
        <button data-action="open-invitation" onclick="steal()">Buka</button></section>
      <section data-section="location" class="senja"><p>{{venue_name}}</p><a href="https://maps.app.goo.gl/abc" target="_blank">Peta</a>
        <script>alert(1)</script></section></body></html>`;
    await request("POST",base+"/import-html",{body:{html:""},status:422});
    const plan=(await request("POST",base+"/import-html",{body:{html}})).data;
    assert.equal(plan.valid,true,plan.issues.join("; "));
    assert.deepEqual(plan.sections.map(row=>[row.key,row.type]),[["cover","COVER"],["location","LOCATION"]]);
    assert.deepEqual(plan.images.map(row=>row.slot),[1]);
    assert.deepEqual(plan.components,["opening","google_maps"]);
    assert.deepEqual(plan.fields.map(row=>row.key),["groom_name","bride_name","venue_name","event_location"]);
    assert.doesNotMatch(plan.sections.map(row=>row.html).join(""),/script|onclick|maps\.app/);
    assert.doesNotMatch(plan.css,/url\(/);
    const crowded="<section>"+["a","b","c","d"].map(name=>"<img src=\""+name+".jpg\" alt=\"\">").join("")+"</section>";
    const rejected=(await request("POST",base+"/import-html",{body:{html:crowded}})).data;
    assert.equal(rejected.valid,false);
    assert.match(rejected.issues[0],/lebih dari 3 gambar/);

    // Apply the plan exactly like the wizard: sections, staged files, manifest, then the image for slot 1.
    for (const row of plan.sections) {
      await request("POST",base+"/sections",{status:201,body:{sectionKey:row.key,name:row.name,type:row.type,required:row.required,enabled:row.enabled}});
    }
    const manifest={schemaVersion:2,name:"Senja",version:"1",stylesheet:"style.css",fields:plan.fields,components:plan.components,
      sections:plan.sections.map((row,index)=>({key:row.key,file:"sections/"+row.key+".html",order:index+1,required:false,enabled:true})),
      images:{maxSlots:3,thumbnailSlot:1,slots:[{slot:1,key:"image_1",filename:"image-01.webp"}]}};
    const jpeg=await sharp({create:{width:8,height:8,channels:3,background:"#c08552"}}).jpeg().toBuffer();
    let imagePath;
    for (const [info,source] of [
      ...plan.sections.map(row=>[{kind:"section",sectionKey:row.key,mimeType:"text/html"},row.html]),
      [{kind:"css",mimeType:"text/css"},plan.css],
      [{kind:"manifest",mimeType:"application/json"},JSON.stringify(manifest)],
      [{kind:"image",slot:1,mimeType:"image/jpeg"},jpeg],
    ]) {
      const bytes=Buffer.from(source);
      const signed=await request("POST",base+"/upload-url",{body:{sessionId,...info,size:bytes.length,replace:true}});
      storage.put(buckets.staging,signed.data.path,bytes,info.mimeType);
      if (info.kind==="image") imagePath=signed.data.path;
    }
    await request("PUT",base+"/images/1",{body:{sessionId,stagingKey:imagePath}});
    await request("PUT",base+"/config",{body:{sessionId,thumbnailSlot:1,bundleIds:[bundleId]}});
    const validated=(await request("POST",base+"/validate")).data;
    assert.deepEqual(validated.findings,[]);
    const preview=await request("GET",base+"/preview");
    assert.match(preview,/Aditya/);
    assert.match(preview,/template-images/);
    assert.match(preview,/google\.com\/maps/);
    assert.doesNotMatch(preview,/steal\(\)|alert\(1\)/);
    assert.equal((await request("POST",base+"/import-html",{body:{html},status:409})).error.code,"ASSETS_FINALIZED");
    await request("POST",base+"/import-html",{token:"user.jwt.test",body:{html},status:403});
  });

  await t.test("permanent delete: only drafts that never reached customers, with their Storage objects",async()=>{
    const rows=(await request("GET","templates?limit=100")).data;
    const senja=rows.find(row=>row.name==="Senja");
    const published=rows.find(row=>row.status==="PUBLISHED");
    assert.ok(senja&&senja.status==="DRAFT"&&published);
    const {rows:[{version_id:versionId}]}=await db.query("SELECT id AS version_id FROM public.template_versions WHERE template_id=$1",[senja.id]);
    const owned=()=>storage.keys().filter(key=>key.includes(senja.id+"/")||key.includes(versionId));
    assert.ok(owned().length>0);
    const before=invalidated;

    await request("DELETE","templates/"+senja.id,{body:{},status:422});
    await request("DELETE","templates/"+senja.id,{token:"user.jwt.test",body:{reason:"uji"},status:403});
    assert.equal((await request("DELETE","templates/"+published.id,{body:{reason:"uji"},status:409})).error.code,"TEMPLATE_NOT_DELETABLE");
    await request("DELETE","templates/"+unknown,{body:{reason:"uji"},status:404});

    const result=(await request("DELETE","templates/"+senja.id,{body:{reason:"Draf percobaan"}})).data;
    assert.equal(result.deleted,true);
    assert.equal(result.storageFailures,0);
    assert.ok(result.objects>0);
    assert.deepEqual(owned(),[]);
    assert.equal(invalidated,before+1);
    for (const table of ["template_versions","template_sections","template_images","upload_sessions"]) {
      const column=table==="template_versions"?"template_id":"template_version_id";
      const value=table==="template_versions"?senja.id:versionId;
      assert.equal((await db.query(`SELECT 1 FROM public.${table} WHERE ${column}=$1`,[value])).rows.length,0,table);
    }
    await request("GET","templates/"+senja.id,{status:404});
    await request("DELETE","templates/"+senja.id,{body:{reason:"lagi"},status:404});
    const {rows:[log]}=await db.query("SELECT reason, previous_values FROM public.audit_logs WHERE action='DELETE_TEMPLATE' AND resource_id=$1",[senja.id]);
    assert.equal(log.reason,"Draf percobaan");
    assert.equal(log.previous_values.name,"Senja");
    // The published template is untouched.
    assert.equal((await request("GET","templates/"+published.id)).data.status,"PUBLISHED");
  });

  await t.test("Mobile PRD §5: 0–3 available templates, optimistic revision, audit, separate from The Collection",async sub=>{
    // Earlier subtests used their minutes' mutation budget; start a fresh rate-limit window.
    sub.mock.timers.enable({apis:["Date"],now:Date.now()+300_000});
    const {rows:fixtures}=await db.query("SELECT id FROM public.templates WHERE slug LIKE 'fixture-%' ORDER BY slug");
    const [f1,f2,f3,f4]=fixtures.map(row=>row.id);
    const collectionBefore=(await request("GET","collection")).data.templates.map(row=>row.id);
    const empty=(await request("GET","mobile-featured")).data;
    assert.deepEqual([empty.revision,empty.maxCount,empty.templates],[0,3,[]]);
    await request("GET","mobile-featured",{token:"user.jwt.test",status:403});
    await request("GET","mobile-featured",{token:null,status:401});
    await request("PUT","mobile-featured",{body:{templateIds:[f1,f2,f3,f4],expectedRevision:0},status:422});
    await request("PUT","mobile-featured",{body:{templateIds:[f1,f1],expectedRevision:0},status:422});
    await request("PUT","mobile-featured",{body:{templateIds:[f1]},status:422});
    await request("PUT","mobile-featured",{body:{templateIds:["not-a-uuid"],expectedRevision:0},status:422});
    // Published with a thumbnail, but no active bundle: not purchasable, so rejected.
    await request("PUT","templates/"+f1+"/bundles",{body:{bundles:[]}});
    const blocked=await request("PUT","mobile-featured",{body:{templateIds:[f1],expectedRevision:0},status:409});
    assert.equal(blocked.error.code,"TEMPLATE_UNAVAILABLE");
    assert.match(blocked.error.message,/paket aktif/);
    assert.equal((await request("PUT","mobile-featured",{body:{templateIds:[unknown],expectedRevision:0},status:409})).error.code,"TEMPLATE_UNAVAILABLE");
    for(const id of [f1,f2,f3]) await request("PUT","templates/"+id+"/bundles",{body:{bundles:[{bundleId}]}});
    const before=invalidated;
    const saved=(await request("PUT","mobile-featured",{body:{templateIds:[f2,f1,f3],expectedRevision:0}})).data;
    assert.equal(saved.revision,1);
    assert.deepEqual(saved.templates.map(row=>[row.id,row.position,row.available]),[[f2,1,true],[f1,2,true],[f3,3,true]]);
    assert.ok(saved.templates.every(row=>row.thumbnailUrl&&row.startingPrice==="9007199254740993"));
    assert.ok(invalidated>before);
    const stale=await request("PUT","mobile-featured",{body:{templateIds:[f1],expectedRevision:0},status:409});
    assert.equal(stale.error.code,"STALE_REVISION");
    const log=(await request("GET","audit-logs?action=REPLACE_MOBILE_FEATURED")).data;
    assert.equal(log.length,1);
    assert.deepEqual([log[0].actorId,log[0].previousValues,log[0].newValues],[admin,[],[f2,f1,f3]]);
    // Database constraints back the API: at most positions 1..3, one row per template.
    await assert.rejects(db.query("INSERT INTO public.mobile_featured_templates(template_id,position,updated_by) VALUES ($1,4,$2)",[f4,admin]));
    await assert.rejects(db.query("UPDATE public.mobile_featured_templates SET template_id=$1 WHERE position=2",[f2]));
    await assert.rejects(db.query("DELETE FROM public.mobile_featured_state"));
    // A template that loses its bundles stays selected for the admin (flagged) but leaves the public view.
    await request("PUT","templates/"+f1+"/bundles",{body:{bundles:[]}});
    const flagged=(await request("GET","mobile-featured")).data.templates.find(row=>row.id===f1);
    assert.deepEqual([flagged.available,flagged.issues],[false,["Belum ada paket aktif"]]);
    const {rows:visible}=await db.query("SELECT id FROM public.mobile_featured_catalog ORDER BY position");
    assert.deepEqual(visible.map(row=>row.id),[f2,f3]);
    // Reorder and clear; The Collection is untouched throughout.
    assert.deepEqual((await request("PUT","mobile-featured",{body:{templateIds:[f3,f2],expectedRevision:1}})).data.templates.map(row=>row.id),[f3,f2]);
    const cleared=(await request("PUT","mobile-featured",{body:{templateIds:[],expectedRevision:2}})).data;
    assert.deepEqual([cleared.revision,cleared.templates],[3,[]]);
    assert.deepEqual((await request("GET","collection")).data.templates.map(row=>row.id),collectionBefore);
  });
});
