import { isRestrictedDeployment, sandboxApiOrigin } from "./api-target";

const restrictedDeployment = isRestrictedDeployment(import.meta.env.VITE_VERCEL_ENV);

const configuredApi = import.meta.env.VITE_API_BASE_URL;
const apiBaseUrl = restrictedDeployment ? sandboxApiOrigin(configuredApi) : configuredApi;

if (!apiBaseUrl) {
  throw new Error(
    restrictedDeployment
      ? "Preview requiere VITE_API_BASE_URL con el origen autorizado de api-pruebas."
      : "VITE_API_BASE_URL is not set. Copy apps/web/.env.example to apps/web/.env.local and set it.",
  );
}

// Optional, unlike apiBaseUrl — a real product-image `cloudinaryPublicId`
// simply can't be rendered without a cloud name to build a delivery URL
// against, but that must degrade to the branded placeholder, never a
// thrown startup error (local dev without Cloudinary credentials still
// needs to run). The cloud name is not a secret — it's a public part of
// every Cloudinary delivery URL a browser already sees.
const cloudinaryCloudName = restrictedDeployment
  ? null
  : import.meta.env.VITE_CLOUDINARY_CLOUD_NAME || null;

// Lenses are not sold online until the shop decides so (ADR-0036); must
// match the API's ONLINE_LENS_SALES. Off unless explicitly "on".
const onlineLensSales = import.meta.env.VITE_ONLINE_LENS_SALES === "on";

export const env = { apiBaseUrl, cloudinaryCloudName, onlineLensSales };
