import { env } from "./env";

// The one place a Cloudinary delivery URL is ever built (ADR-0010: the
// DB/API only ever carry a public_id, never a URL) — every component
// that renders a product image goes through here, never string-
// concatenates one itself. No Cloudinary SDK/dependency needed
// frontend-side; the delivery URL format is a stable, documented public
// contract (https://res.cloudinary.com/<cloud>/image/upload/
// <transformations>/<public_id>), confirmed against Cloudinary's own
// docs before implementing.

/** LOCAL DEMO ONLY (docs/DEMO_LOCAL.md): on the Vite dev server with
 * VITE_DEMO_IMAGE_ORIGIN set, every product photo is a fictitious drawing
 * served by the local simulator — Cloudinary is never contacted and no
 * transformation is generated. `import.meta.env.DEV` is the literal
 * `false` in production builds, so this does not exist in what is
 * deployed (checked with a build + grep). */
function localDemoImageUrl(publicId: string, width: number): string | null {
  if (import.meta.env.DEV && import.meta.env.VITE_DEMO_IMAGE_ORIGIN) {
    return `${import.meta.env.VITE_DEMO_IMAGE_ORIGIN}/demo-img/${encodeURIComponent(publicId)}?w=${Math.round(width)}`;
  }
  return null;
}

export interface CloudinaryUrlOptions {
  /** Target display width in px — becomes `w_<n>` plus f_auto/q_auto. */
  width: number;
}

// Returns null (never a broken/guessed URL) when no cloud name is
// configured — every caller already has a placeholder fallback for
// exactly this case (see ResponsiveImage).
export function buildCloudinaryUrl(
  publicId: string,
  { width }: CloudinaryUrlOptions,
): string | null {
  const demo = localDemoImageUrl(publicId, width);
  if (demo) return demo;
  if (!env.cloudinaryCloudName) return null;
  // f_auto/q_auto: automatic format (WebP/AVIF where the requesting
  // browser supports it) and automatic quality — the two transforms
  // that matter most for real-world transferred size, applied on every
  // single delivery URL this app ever builds, never opted out of.
  const transformations = `f_auto,q_auto,w_${Math.round(width)}`;
  return `https://res.cloudinary.com/${env.cloudinaryCloudName}/image/upload/${transformations}/${publicId}`;
}

// A `srcset` string across a handful of widths so a phone never
// downloads a desktop-sized original (§16/§55) — deliberately a short,
// fixed list per context rather than one-per-integer-pixel; that would
// be overengineering for a catalog at this scale.
export function buildCloudinarySrcSet(publicId: string, widths: readonly number[]): string | null {
  if (!env.cloudinaryCloudName && !localDemoImageUrl(publicId, 1)) return null;
  return widths
    .map((width) => `${buildCloudinaryUrl(publicId, { width })} ${Math.round(width)}w`)
    .join(", ");
}

// Named per rendering context (§15) rather than one global size — a
// catalog grid card, a product-detail hero image, and an admin
// thumbnail have genuinely different real display sizes.
export const CLOUDINARY_WIDTHS = {
  card: [320, 480, 640] as const,
  detailMain: [480, 800, 1200] as const,
  detailThumbnail: [64, 128] as const,
  adminThumbnail: [96, 160] as const,
};

// Zoom (product detail lens and enlarged view): the largest image the
// asset really has, up to ZOOM_MAX_WIDTH. `c_limit` scales down but never
// up, so a 1500 px original comes back at 1500 px — real detail, never an
// upscaled blur — while f_auto/q_auto stay on as everywhere else. Only
// requested when a visitor actually zooms (hover or opening the view),
// never for catalog cards.
export const CLOUDINARY_ZOOM_MAX_WIDTH = 2000;

export function buildCloudinaryZoomUrl(publicId: string): string | null {
  const demo = localDemoImageUrl(publicId, CLOUDINARY_ZOOM_MAX_WIDTH);
  if (demo) return demo;
  if (!env.cloudinaryCloudName) return null;
  return `https://res.cloudinary.com/${env.cloudinaryCloudName}/image/upload/f_auto,q_auto,c_limit,w_${CLOUDINARY_ZOOM_MAX_WIDTH}/${publicId}`;
}
