import { z } from "zod";
import { draftMetadata } from "../templates/drafts.mjs";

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
  fileInput.extend({kind:z.literal("css")}).strict(),
  fileInput.extend({kind:z.literal("manifest")}).strict(),
]);
export const sectionCreate = z.object({
  sectionKey: slug, name, type: enumSection, htmlKey:z.string().max(512).optional(), required: z.boolean().default(false), enabled: z.boolean().default(true),
}).strict();
export const sectionPatch = z.object({name,type:enumSection,required:z.boolean(),enabled:z.boolean()}).partial().strict()
  .refine(input=>Object.keys(input).length>0);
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
export const retry = z.object({reason}).strict();
export const removal = z.object({reason}).strict();
export const editorState = z.object({
  thumbnailSlot:slot.nullable().optional(), manifestText:z.string().max(60000).nullable().optional(),
}).strict().refine(input=>Object.keys(input).length>0);
