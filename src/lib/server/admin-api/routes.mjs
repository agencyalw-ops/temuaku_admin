import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError, jsonData, readImage, readJson } from "./http.mjs";
import * as schemas from "./schemas.mjs";
import { orderSettingsInput } from "../user-api/order-settings.mjs";
import { manualOrderSchemas as manual } from "./manual-orders.mjs";
import { photoFolderSchemas as folders, photoRole } from "./photo-folders.mjs";

const imageSlot = z.string().regex(/^[1-3]$/).transform(Number);
const paramSchemas = { slot: imageSlot, field: schemas.sampleField, role: photoRole };
const requestKey = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);

function query(request, schema) {
  return schema.parse(Object.fromEntries(new URL(request.url).searchParams));
}

const success = value => ({ body: jsonData(value) });
const created = value => ({ status: 201, body: jsonData(value) });
const listResult = body => ({ body });
const noContent = { status: 204 };

function route(method, pattern, handler) {
  return { method, parts:pattern.split("/"), handler };
}

export function createAdminRoutes({
  catalog, assets, workflow, versions, vouchers, business, manualOrders, photoFolders, engine,
  invalidateCatalog = () => {}, onPublished = () => {}, onPhotosChanged = () => {},
}) {
  // A photo library change shows on the catalog and in the demos of every template using the folder.
  const photosChanged = data => {
    invalidateCatalog();
    if (data.refreshVersionIds?.length) onPhotosChanged(data.refreshVersionIds);
    return success(data.folder ?? { templateId: data.templateId, photoFolderId: data.photoFolderId });
  };
  const routes = [
    route("GET","dashboard",async ({actor}) => success({...await catalog.dashboard(actor),business:await business.metrics(actor)})),
    route("GET","templates",async ({actor,request}) => listResult(await catalog.listTemplates(actor,query(request,schemas.templateList)))),
    route("POST","templates",async ({actor,request}) => {
      const data=await readJson(request,schemas.draftCreate);
      const header=request.headers.get("Idempotency-Key");
      if(header&&data.idempotencyKey&&header!==data.idempotencyKey) throw new ApiError(422,"INVALID_REQUEST_KEY","Idempotency key tidak cocok.");
      const key=requestKey.parse(header??data.idempotencyKey??randomUUID());
      return created(await catalog.createTemplate(actor,data,key));
    }),
    route("GET","templates/:id",async ({actor,id}) => success(await catalog.templateDetail(actor,id))),
    route("PATCH","templates/:id",async ({actor,id,request}) => {
      const data=await catalog.updateTemplate(actor,id,await readJson(request,schemas.draftUpdate));
      invalidateCatalog();
      return success(data);
    }),
    route("GET","templates/:id/versions",async ({actor,id,request}) => listResult(await catalog.listVersions(actor,id,query(request,schemas.versionsList)))),
    route("POST","templates/:id/versions",async ({actor,id,request}) => created(await versions.createVersion(actor,id,await readJson(request,schemas.newVersion)))),
    route("POST","templates/:id/archive",async ({actor,id,request}) => {
      const data=await catalog.retireTemplate(actor,id,await readJson(request,schemas.retire),"archive");
      invalidateCatalog();
      return success(data);
    }),
    route("DELETE","templates/:id",async ({actor,id,request}) => {
      const data=await catalog.deleteTemplate(actor,id,await readJson(request,schemas.removal));
      invalidateCatalog();
      return success(data);
    }),
    route("POST","templates/:id/remove",async ({actor,id,request}) => {
      const data=await catalog.retireTemplate(actor,id,await readJson(request,schemas.retire),"remove");
      invalidateCatalog();
      return success(data);
    }),
    ...(photoFolders ? [
      route("PUT","templates/:id/photo-folder",async ({actor,id,request}) =>
        photosChanged(await photoFolders.assign(actor,id,await readJson(request,folders.assign)))),
      route("GET","photo-folders",async ({actor}) => success(await photoFolders.list(actor))),
      route("POST","photo-folders",async ({actor,request}) => created(await photoFolders.create(actor,await readJson(request,folders.create)))),
      route("GET","photo-folders/:id",async ({actor,id}) => success(await photoFolders.detail(actor,id))),
      route("PATCH","photo-folders/:id",async ({actor,id,request}) => success(await photoFolders.rename(actor,id,await readJson(request,folders.rename)))),
      route("DELETE","photo-folders/:id",async ({actor,id}) => success(await photoFolders.remove(actor,id))),
      route("PUT","photo-folders/:id/photos/:role",async ({actor,id,role,request}) =>
        photosChanged(await photoFolders.putPhoto(actor,id,role,await readImage(request)))),
      route("POST","photo-folders/:id/photos/:role/copy",async ({actor,id,role,request}) =>
        photosChanged(await photoFolders.copyPhoto(actor,id,role,await readJson(request,folders.copy)))),
      route("DELETE","photo-folders/:id/photos/:role",async ({actor,id,role}) =>
        photosChanged(await photoFolders.deletePhoto(actor,id,role))),
    ] : []),
    route("PUT","templates/:id/bundles",async ({actor,id,request}) => {
      const data=await catalog.assignBundles(actor,id,await readJson(request,schemas.bundles));
      invalidateCatalog();
      return success(data);
    }),

    route("GET","template-versions/:id",async ({actor,id}) => success(await assets.inspectVersion(actor,id))),
    route("GET","template-versions/:id/editor-state",async ({actor,id}) => success(await assets.editorState(actor,id))),
    route("PUT","template-versions/:id/editor-state",async ({actor,id,request}) =>
      success(await assets.saveEditorState(actor,id,await readJson(request,schemas.editorState)))),
    route("POST","template-versions/:id/upload-session",async ({actor,id,request}) =>
      created(await assets.startSession(actor,id,await readJson(request,schemas.sessionCreate)))),
    route("GET","template-versions/:id/upload-session",async ({actor,id}) => success(await assets.currentSession(actor,id))),
    route("DELETE","template-versions/:id/upload-session/:sessionId",async ({actor,id,sessionId}) => {
      await assets.cancelSession(actor,id,sessionId);
      return noContent;
    }),
    route("POST","template-versions/:id/upload-url",async ({actor,id,request}) =>
      success(await assets.signedUpload(actor,id,await readJson(request,schemas.uploadUrl)))),
    route("POST","template-versions/:id/import-html",async ({actor,id,request}) =>
      success(await assets.importHtml(actor,id,await readJson(request,schemas.templateImport,{limit:3*1024*1024})))),
    route("GET","template-versions/:id/sections",async ({actor,id}) => success(await assets.listSections(actor,id))),
    route("POST","template-versions/:id/sections",async ({actor,id,request}) =>
      created(await assets.createSection(actor,id,await readJson(request,schemas.sectionCreate)))),
    route("PATCH","template-versions/:id/sections/:sectionId",async ({actor,id,sectionId,request}) =>
      success(await assets.updateSection(actor,id,sectionId,await readJson(request,schemas.sectionPatch)))),
    route("DELETE","template-versions/:id/sections/:sectionId",async ({actor,id,sectionId}) => {
      await assets.deleteSection(actor,id,sectionId);
      return noContent;
    }),
    route("PUT","template-versions/:id/sections/reorder",async ({actor,id,request}) =>
      success(await assets.orderSections(actor,id,await readJson(request,schemas.reorder)))),
    route("GET","template-versions/:id/images",async ({actor,id}) => success(await assets.images(actor,id))),
    route("PUT","template-versions/:id/images/:slot",async ({actor,id,slot,request}) =>
      success(await assets.attachImage(actor,id,slot,await readJson(request,schemas.attach)))),
    route("GET","template-versions/:id/samples",async ({actor,id}) => success(await assets.samples(actor,id))),
    route("DELETE","template-versions/:id/samples/:field",async ({actor,id,field}) => {
      await assets.deleteSample(actor,id,field);
      return noContent;
    }),
    route("DELETE","template-versions/:id/images/:slot",async ({actor,id,slot}) => {
      await assets.deleteImage(actor,id,slot);
      return noContent;
    }),
    route("PUT","template-versions/:id/config",async ({actor,id,request}) =>
      success(await assets.updateConfig(actor,id,await readJson(request,schemas.config)))),
    route("POST","template-versions/:id/validate",async ({actor,id,request}) =>
      success(await workflow.validate(actor,id,await readJson(request,schemas.validate,{optional:true})))),
    route("GET","template-versions/:id/preview",({actor,id,request}) => engine.preview(actor,id,query(request,schemas.getSection).section)),
    route("POST","template-versions/:id/publish",async ({actor,id,request}) => {
      const data=await workflow.publish(actor,id,await readJson(request,schemas.publish));
      invalidateCatalog();
      onPublished(data.currentVersionId);
      return success(data);
    }),

    route("GET","categories",async ({actor,request}) => listResult(await catalog.listCategories(actor,query(request,schemas.categoryList)))),
    route("POST","categories",async ({actor,request}) => created(await catalog.createCategory(actor,await readJson(request,schemas.categoryCreate)))),
    route("PATCH","categories/:id",async ({actor,id,request}) => {
      const data=await catalog.updateCategory(actor,id,await readJson(request,schemas.categoryPatch));
      invalidateCatalog();
      return success(data);
    }),
    route("DELETE","categories/:id",async ({actor,id,request}) => {
      await catalog.deleteCategory(actor,id,await readJson(request,schemas.removal));
      invalidateCatalog();
      return noContent;
    }),
    route("GET","bundles",async ({actor,request}) => listResult(await catalog.listBundles(actor,query(request,schemas.list)))),
    route("POST","bundles",async ({actor,request}) => created(await catalog.createBundle(actor,await readJson(request,schemas.bundleCreate)))),
    route("PATCH","bundles/:id",async ({actor,id,request}) => {
      const data=await catalog.updateBundle(actor,id,await readJson(request,schemas.bundlePatch));
      invalidateCatalog();
      return success(data);
    }),

    route("DELETE","bundles/:id",async ({actor,id,request}) => {
      await catalog.deleteBundle(actor,id,await readJson(request,schemas.removal));
      invalidateCatalog();
      return noContent;
    }),

    route("GET","orders",async ({actor,request}) => listResult(await business.listOrders(actor,query(request,schemas.orderList)))),
    route("GET","orders/:id",async ({actor,id}) => success(await business.orderDetail(actor,id))),
    route("POST","orders/:id/apply-extension",async ({actor,id,request}) =>
      success(await business.applyExtension(actor,id,await readJson(request,schemas.retry)))),
    route("GET","payments",async ({actor,request}) => listResult(await business.listPayments(actor,query(request,schemas.paymentList)))),
    route("GET","invitations",async ({actor,request}) => listResult(await business.listInvitations(actor,query(request,schemas.invitationList)))),
    route("GET","invitations/:id",async ({actor,id}) => success(await business.invitationDetail(actor,id))),
    route("POST","invitations/:id/activation-deadline",async ({actor,id,request}) =>
      success(await business.extendActivation(actor,id,await readJson(request,schemas.activationDeadline)))),
    route("GET","customers",async ({actor,request}) => listResult(await business.listCustomers(actor,query(request,schemas.customerList)))),
    route("GET","customers/:id",async ({actor,id}) => success(await business.customerDetail(actor,id))),
    route("GET","refunds",async ({actor,request}) => listResult(await business.listRefunds(actor,query(request,schemas.refundList)))),
    route("GET","refunds/:id",async ({actor,id}) => success(await business.refundDetail(actor,id))),
    route("POST","refunds/:id/review",async ({actor,id,request}) =>
      success(await business.reviewRefund(actor,id,await readJson(request,schemas.refundReview)))),

    route("GET","vouchers",async ({actor,request}) => listResult(await vouchers.listVouchers(actor,query(request,schemas.voucherList)))),
    route("POST","vouchers",async ({actor,request}) => created(await vouchers.createVoucher(actor,await readJson(request,schemas.voucherCreate)))),
    route("GET","vouchers/:id",async ({actor,id}) => success(await vouchers.voucherDetail(actor,id))),
    route("PATCH","vouchers/:id",async ({actor,id,request}) => success(await vouchers.updateVoucher(actor,id,await readJson(request,schemas.voucherPatch)))),
    route("DELETE","vouchers/:id",async ({actor,id,request}) => {
      await vouchers.deleteVoucher(actor,id,await readJson(request,schemas.removal));
      return noContent;
    }),

    route("GET","collection",async ({actor}) => success(await catalog.getCollection(actor))),
    route("PUT","collection",async ({actor,request}) => {
      const data=await catalog.updateCollection(actor,await readJson(request,schemas.collection));
      invalidateCatalog();
      return success(data);
    }),
    route("GET","mobile-featured",async ({actor}) => success(await catalog.getMobileFeatured(actor))),
    route("PUT","mobile-featured",async ({actor,request}) => {
      const data=await catalog.updateMobileFeatured(actor,await readJson(request,schemas.mobileFeatured));
      invalidateCatalog();
      return success(data);
    }),
    route("GET","audit-logs",async ({actor,request}) => listResult(await catalog.listAudit(actor,query(request,schemas.auditList)))),
    route("GET","settings",async ({actor}) => success(await catalog.configuration(actor))),
    // Assisted Order PRD v1.4 (stage 2a): WhatsApp orders.
    ...(manualOrders ? [
      route("GET","manual-orders",async ({actor,request}) => listResult(await manualOrders.list(actor,query(request,manual.list)))),
      route("POST","manual-orders",async ({actor,request}) => created(await manualOrders.create(actor,await readJson(request,manual.create)))),
      route("GET","manual-orders/:id",async ({actor,id}) => success(await manualOrders.detail(actor,id))),
      route("POST","manual-orders/:id/verify-payment",async ({actor,id,request}) =>
        success(await manualOrders.verifyPayment(actor,id,await readJson(request,manual.verifyPayment)))),
      route("POST","manual-orders/:id/assign",async ({actor,id,request}) => success(await manualOrders.assign(actor,id,await readJson(request,manual.assign)))),
      route("POST","manual-orders/:id/advance",async ({actor,id,request}) => success(await manualOrders.advance(actor,id,await readJson(request,manual.advance)))),
      route("POST","manual-orders/:id/publish",async ({actor,id,request}) => success(await manualOrders.publish(actor,id,await readJson(request,manual.publish)))),
      route("POST","manual-orders/:id/cancel",async ({actor,id,request}) => success(await manualOrders.cancel(actor,id,await readJson(request,manual.cancel)))),
      // Stage 2b: content editor, media, preview and the customer's review link.
      route("GET","manual-orders/:id/editor",async ({actor,id}) => success(await manualOrders.editor(actor,id))),
      route("PATCH","manual-orders/:id/content",async ({actor,id,request}) =>
        success(await manualOrders.saveContent(actor,id,await readJson(request,manual.content,{limit:64*1024})))),
      route("GET","manual-orders/:id/media",async ({actor,id}) => success(await manualOrders.mediaList(actor,id))),
      route("POST","manual-orders/:id/media/upload-session",async ({actor,id,request}) =>
        created(await manualOrders.mediaSession(actor,id,await readJson(request,manual.mediaSession)))),
      route("POST","manual-orders/:id/media/complete",async ({actor,id,request}) =>
        success(await manualOrders.mediaComplete(actor,id,await readJson(request,manual.mediaComplete)))),
      route("DELETE","manual-orders/:id/media/uploads/:uploadId",async ({actor,id,uploadId}) => success(await manualOrders.mediaCancel(actor,id,uploadId))),
      route("DELETE","manual-orders/:id/media/:mediaId",async ({actor,id,mediaId}) => success(await manualOrders.mediaRemove(actor,id,mediaId))),
      route("GET","manual-orders/:id/preview",({actor,id}) => manualOrders.preview(actor,id)),
      route("POST","manual-orders/:id/review-link",async ({actor,id}) => success(await manualOrders.reviewLink(actor,id))),
    ] : []),
    route("GET","order-settings",async ({actor}) => success(await catalog.orderSettings(actor))),
    route("PATCH","order-settings",async ({actor,request}) => {
      const data=await catalog.updateOrderSettings(actor,await readJson(request,orderSettingsInput));
      // The public catalog serves the mode and number from the same tagged cache.
      invalidateCatalog();
      return success(data);
    }),
    route("GET","storage/sessions",async ({actor,request}) => listResult(await catalog.listUploadSessions(actor,query(request,schemas.list)))),
    route("GET","storage/sessions/:id",async ({actor,id}) => success(await catalog.uploadSessionDetail(actor,id))),
    route("GET","storage/jobs",async ({actor,request}) => listResult(await catalog.listJobs(actor,query(request,schemas.jobsList)))),
    route("POST","storage/jobs/:id/retry",async ({actor,id,request}) =>
      success(await catalog.retryJob(actor,id,await readJson(request,schemas.retry)))),
  ];

  return async function dispatch({request,actor,path}) {
    let matchedPath=false;
    for (const registered of routes) {
      if (registered.parts.length!==path.length||
        !registered.parts.every((part,index)=>part.startsWith(":")||part===path[index])) continue;
      matchedPath=true;
      if (request.method!==registered.method) continue;
      const params={};
      for (const [index,part] of registered.parts.entries()) if (part.startsWith(":")) {
        const name=part.slice(1);
        params[name]=(paramSchemas[name]??schemas.uuid).parse(path[index]);
      }
      return registered.handler({request,actor,...params});
    }
    if (matchedPath) throw new ApiError(405,"METHOD_NOT_ALLOWED","Metode ini tidak tersedia untuk endpoint.");
    throw new ApiError(404,"NOT_FOUND","Endpoint tidak ditemukan.");
  };
}
