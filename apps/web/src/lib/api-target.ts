export const PRODUCTION_API_ORIGIN = "https://soluciones-opticas-api-production.up.railway.app";
export const SANDBOX_API_ORIGIN = "https://api-pruebas-production-bff2a278.up.railway.app";

export function isRestrictedDeployment(vercelEnv: string | undefined): boolean {
  return Boolean(vercelEnv && vercelEnv !== "production" && vercelEnv !== "development");
}

export function sandboxApiOrigin(configuredUrl: string | undefined): string | null {
  return configuredUrl === SANDBOX_API_ORIGIN || configuredUrl === `${SANDBOX_API_ORIGIN}/`
    ? SANDBOX_API_ORIGIN
    : null;
}
