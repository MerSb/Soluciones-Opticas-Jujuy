/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL: string;
  readonly VITE_VERCEL_ENV?: string;
  readonly VITE_ONLINE_LENS_SALES?: string;
  /** Local demo only (Vite dev server): docs/DEMO_LOCAL.md. */
  readonly VITE_DEMO_MP_CHECKOUT_ORIGIN?: string;
  /** Local demo only: fictitious product photos (docs/DEMO_LOCAL.md). */
  readonly VITE_DEMO_IMAGE_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
