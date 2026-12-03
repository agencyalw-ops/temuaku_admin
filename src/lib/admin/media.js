const sampleMedia = {
  "/images/mobile-wedding-couple.webp": "/admin-media/wedding-couple.webp",
  "/images/mobile-wedding-hero.webp": "/admin-media/wedding-stationery.webp",
  "/images/wedding-placeholder.webp": "/admin-media/wedding-landscape.webp",
};

export const adminMedia = {
  couple: sampleMedia["/images/mobile-wedding-couple.webp"],
  stationery: sampleMedia["/images/mobile-wedding-hero.webp"],
  landscape: sampleMedia["/images/wedding-placeholder.webp"],
};

export function resolveAdminMedia(source) {
  return Object.hasOwn(sampleMedia, source) ? sampleMedia[source] : source;
}
