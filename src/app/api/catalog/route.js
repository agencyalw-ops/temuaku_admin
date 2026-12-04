import { randomUUID } from "node:crypto";
import { z, ZodError } from "zod";
import { list } from "@/lib/server/admin-api/schemas.mjs";
import { pageQuery } from "@/lib/server/admin-api/db.mjs";
import { storagePool } from "@/lib/server/storage/postgres.mjs";
import { validateObjectKey } from "@/lib/server/storage/objects.mjs";

const parameters = list.extend({ featured:z.enum(["true","false"]).transform(value=>value==="true").default(false) });
let pool;

export async function GET(request) {
  const url = new URL(request.url);
  const requestId = randomUUID();
  const headers = {"Cache-Control":"no-store","X-Request-Id":requestId};
  try {
    const query = parameters.parse(Object.fromEntries(url.searchParams));
    pool ??= storagePool(process.env);
    const origin = new URL(process.env.SUPABASE_URL).origin;
    const body = await pageQuery(pool,query.featured ? {...query,page:1,limit:7,sort:"name"} : query,{
      table:query.featured ? "public.featured_catalog" : "public.published_catalog",
      name:query.featured ? "x.position" : "lower(x.name)",date:"x.published_at",
      search:query.featured ? undefined : "concat_ws(' ',x.name,x.slug,x.description)",
      columns:`x.*,
        (SELECT i.object_key FROM public.template_versions v JOIN public.template_images i
         ON i.template_version_id=v.id AND i.slot=v.thumbnail_slot AND i.bucket='template-images'
         WHERE v.id=x.version_id) AS thumbnail_key,
        (SELECT min(coalesce(tb.price_override,b.price))::text FROM public.template_bundles tb JOIN public.bundles b ON b.id=tb.bundle_id
         WHERE tb.template_id=x.id AND tb.is_active AND b.is_active) AS starting_price`,
      translate:row=>{
        const thumbnail = row.thumbnail_key && validateObjectKey(row.thumbnail_key).split("/").map(encodeURIComponent).join("/");
        return {
          id:row.id,slug:row.slug,name:row.name,description:row.description,categorySlug:row.category_slug,
          publishedAt:row.published_at,startingPrice:row.starting_price,position:row.position,
          thumbnailUrl:thumbnail ? origin+"/storage/v1/object/public/template-images/"+thumbnail : null,
        };
      },
    });
    return Response.json(body,{headers});
  } catch (error) {
    if(error instanceof ZodError) return Response.json({error:{code:"INVALID_INPUT",message:"Parameter katalog tidak valid."}},{status:422,headers});
    console.error("catalog-api failure",{requestId});
    return Response.json({error:{code:"INTERNAL_ERROR",message:"Katalog tidak dapat dimuat."}},{status:500,headers});
  }
}
