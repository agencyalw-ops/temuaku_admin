import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { engineServices } from "../templates/engine";
import { createCatalogApi, createCatalogQueries } from "./catalog.mjs";
import { createUserHandler, userServices } from "./runtime";

let queries;
function catalogQueries() {
  const { pool, env } = userServices();
  queries ??= createCatalogQueries({ db: pool, storageOrigin: new URL(env.SUPABASE_URL).origin });
  return queries;
}

// Catalog reads are cached on the server and invalidated by the admin API (revalidateTag("published-catalog")) on
// publish/archive/remove, bundle and collection changes. Checkout never reads from this cache.
async function cachedCatalog(name, args) {
  "use cache";
  cacheTag("published-catalog");
  cacheLife("minutes");
  return catalogQueries()[name](...args);
}

const cachedQueries = new Proxy({}, { get: (_, name) => (...args) => cachedCatalog(name, args) });

export const handleCatalog = createUserHandler(services => ({
  catalog: createCatalogApi({
    queries: cachedQueries,
    demo: (versionId, options) => engineServices().engine.demo(versionId, options),
    tryOnShell: versionId => engineServices().engine.tryOnShell(versionId),
    frameAncestors: () => services.origins,
  }),
}), "catalog-api");
