import { z } from "zod";
import { draftMetadata } from "../templates/drafts.mjs";
import { sampleField } from "../storage/objects.mjs";

export { sampleField };

export const uuid = z.uuid().transform(value => value.toLowerCase());
const key = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_:-]+$/);
const name = z.string().trim().min(1).max(80);
const slug = z.string().trim().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const description = z.string().trim().max(500);
const reason = z.string().trim().min(1).max(500);
const int = z.number().int().min(0).max(2147483647);
const positive = int.min(1);
const decimal = z.string().regex(/^(?:0|[1-9]\d{0,18})$/).pipe(z.string().refine(value => BigInt(value) <= 9223372036854775807n));
const slot = z.number().int().min(1).max(3);
const enumSection = z.enum(["COVER","COUPLE","EVENT","COUNTDOWN","GALLERY","LOCATION","STORY","CLOSING","CUSTOM"]);
const boolParam = z.enum(["true","false"]).transform(value => value === "true");

export const templateStatus = z.enum(["DRAFT", "PUBLISHED", "ARCHIVED", "REMOVED"]);
export const versionStatus = z.enum(["DRAFT", "VALIDATING", "READY", "PUBLISHED", "FAILED", "RETIRED"]);
export const jobStatus = z.enum(["PENDING", "RUNNING", "COMPLETED", "FAILED"]);
const page = z.string().regex(/^[1-9]\d{0,6}$/).transform(Number).pipe(z.number().max(1_000_000)).default(1);
const limit = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).pipe(z.number().max(100)).default(20);
export const list = z.object({
  page, limit, search: z.string().trim().max(160).optional(),
  sort: z.enum(["newest","oldest","name"]).default("newest"),
}).strict();
export const templateList = list.extend({ status: templateStatus.optional(), categoryId: uuid.optional() });
export const categoryList = list.extend({ active: boolParam.optional() });
export const versionsList = list.extend({ status: versionStatus.optional() });
export const jobsList = list.extend({ status: jobStatus.optional() });
export const auditList = list.extend({
  action: z.string().trim().min(1).max(80).optional(),
  actorId: uuid.optional(),
  resourceId: uuid.optional(),
  resourceType: z.string().trim().min(1).max(80).optional(),
});

const permutation = z.array(uuid).max(1000).refine(items => new Set(items).size === items.length);
export const collectionIds = permutation.length(7);
export const getSection = z.object({ section: slug.optional() }).strict();
export const draftCreate = draftMetadata.extend({ slug: slug.optional(), idempotencyKey: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/).optional() }).strict();
export const draftUpdate = draftMetadata.partial().strict().refine(input => Object.keys(input).length > 0);
export const newVersion = z.object({ version: positive, baseVersionId: uuid.optional(), releaseNotes: description.optional() }).strict();
export const sessionCreate = z.object({ idempotencyKey: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/) }).strict();
const fileInput = z.object({ sessionId: uuid, mimeType: z.string().max(100), size: z.number().int().positive(), replace:z.boolean().optional() });
export const uploadUrl = z.discriminatedUnion("kind", [
  fileInput.extend({kind:z.literal("section"),sectionKey:slug}).strict(),
  fileInput.extend({kind:z.literal("image"),slot}).strict(),
  fileInput.extend({kind:z.literal("font"),name:slug}).strict(),
  fileInput.extend({kind:z.literal("sample"),field:sampleField}).strict(),
  fileInput.extend({kind:z.literal("css")}).strict(),
  fileInput.extend({kind:z.literal("manifest")}).strict(),
]);
export const sectionCreate = z.object({
  sectionKey: slug, name, type: enumSection, htmlKey:z.string().max(512).optional(), required: z.boolean().default(false), enabled: z.boolean().default(true),
}).strict();
export const sectionPatch = z.object({name,type:enumSection,required:z.boolean(),enabled:z.boolean()}).partial().strict()
  .refine(input=>Object.keys(input).length>0);
export const templateImport = z.object({ html: z.string().min(1).max(1024 * 1024) }).strict();
export const reorder = z.object({sectionIds:permutation}).strict();
export const attach = z.object({sessionId:uuid,stagingKey:z.string().max(512).optional()}).strict();
export const config = z.object({
  sessionId:uuid.optional(), cssKey:z.string().max(512).optional(),manifestKey:z.string().max(512).optional(),
  thumbnailSlot:slot.nullable().optional(),bundleIds:permutation.optional(),
}).strict().refine(input=>Object.keys(input).length>0);
export const validate = z.object({sessionId:uuid.optional()}).strict();
export const publish = z.object({idempotencyKey:key,expectedRevision:z.iso.datetime(),sessionId:uuid.optional()}).strict();
export const retire = z.object({reason,templateIds:collectionIds.optional()}).strict();

const categoryFields = z.object({name,slug,description:description.nullable(),isActive:z.boolean(),sortOrder:int}).strict();
export const categoryCreate = categoryFields.extend({description:description.nullable().default(null),isActive:z.boolean().default(true),sortOrder:int.default(0)});
export const categoryPatch = categoryFields.partial().refine(input=>Object.keys(input).length>0);
const bundleFields = z.object({
  name, slug, description, price:decimal, durationDays:positive, activationWindowDays:int, maxPhotos:int, maxMusicSize:decimal,
  extensionPrice:decimal.nullable(), extensionEnabled:z.boolean(), features:z.record(z.string(),z.json()), isActive:z.boolean(),
}).strict();
export const bundleCreate = bundleFields.extend({
  extensionPrice:decimal.nullable().default(null),extensionEnabled:z.boolean().default(false),
  features:z.record(z.string(),z.json()).default({}),isActive:z.boolean().default(true),
});
export const bundlePatch = bundleFields.partial().refine(input=>Object.keys(input).length>0);
export const bundles = z.object({bundles:z.array(z.object({bundleId:uuid,priceOverride:decimal.nullable().default(null)}).strict()).max(200)})
  .strict().refine(({bundles})=>new Set(bundles.map(item=>item.bundleId)).size===bundles.length);
export const collection = z.object({templateIds:collectionIds}).strict();
// Mobile "Template Unggulan": 0–3 distinct templates in display order (an empty list clears it).
export const mobileFeatured = z.object({templateIds:permutation.max(3),expectedRevision:z.number().int().min(0)}).strict();
export const retry = z.object({reason}).strict();
export const removal = z.object({reason}).strict();
export const editorState = z.object({
  thumbnailSlot:slot.nullable().optional(), manifestText:z.string().max(60000).nullable().optional(),
}).strict().refine(input=>Object.keys(input).length>0);

const voucherCode = z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9_-]{3,40}$/));
const instant = z.iso.datetime({offset:true});
const eligibility = z.object({
  bundleIds:z.array(uuid).max(50).optional(),
  templateIds:z.array(uuid).max(200).optional(),
  orderTypes:z.array(z.enum(["PURCHASE","EXTENSION"])).min(1).max(2).optional(),
}).strict();
const voucherFields = z.object({
  code:voucherCode, description, discountType:z.enum(["PERCENT","FIXED"]), value:decimal, maxDiscount:decimal.nullable(),
  minPurchase:decimal, validFrom:instant, validUntil:instant, usageLimit:positive.nullable(), perUserLimit:positive,
  eligibility, isActive:z.boolean(),
}).strict();
export const voucherCreate = voucherFields.extend({
  description:description.default(""), maxDiscount:decimal.nullable().default(null), minPurchase:decimal.default("0"),
  usageLimit:positive.nullable().default(null), perUserLimit:positive.default(1), eligibility:eligibility.default({}),
  isActive:z.boolean().default(true),
});
export const voucherPatch = voucherFields.partial().refine(input=>Object.keys(input).length>0);
export const voucherList = list.extend({ state:z.enum(["ACTIVE","SCHEDULED","EXPIRED","EXHAUSTED","INACTIVE"]).optional() });

export const orderList = list.extend({
  status:z.enum(["PENDING","PAID","FAILED","EXPIRED","CANCELLED","REFUNDED"]).optional(), type:z.enum(["PURCHASE","EXTENSION"]).optional(),
});
export const customerList = list.extend({ status:z.enum(["ACTIVE","SUSPENDED"]).optional(), buyer:boolParam.optional() });
export const paymentList = list.extend({ status:z.enum(["PENDING","VERIFIED","FAILED","EXPIRED","CANCELLED","REFUNDED"]).optional() });
export const invitationList = list.extend({ status:z.enum(["DRAFT","ACTIVE","EXPIRED","REVOKED","PURGED"]).optional() });
export const refundList = list.extend({ status:z.enum(["REQUESTED","APPROVED","REJECTED","PROCESSING","COMPLETED","FAILED"]).optional() });
export const activationDeadline = z.object({ deadline:instant, reason }).strict();
export const refundReview = z.object({ approve:z.boolean(), amount:decimal.optional(), reason }).strict()
  .refine(input=>input.approve||input.amount===undefined,{path:["amount"]});
