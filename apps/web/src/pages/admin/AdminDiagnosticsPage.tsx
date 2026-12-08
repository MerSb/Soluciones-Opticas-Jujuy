import { SeoHead } from "../../components/ui/SeoHead";
import { StatusMessage } from "../../components/ui/StatusMessage";
import { useApiBuildInfoQuery } from "../../services/queries/admin-diagnostics";

// Which commit each half of the deployment is running
// (docs/IDENTIFICACION_DEPLOY.md). Admin-only; nothing here is public.

const WARNING_LABELS: Record<string, string> = {
  sha_conflict: "El commit de la plataforma y el del manifiesto difieren.",
  tree_unverified: "El código del build no coincide con el commit del manifiesto: no certificado.",
  env_unverified: "Commit tomado de una variable sin id de despliegue: no verificable.",
  sha_unknown: "No se pudo identificar el commit de la API.",
  dirty: "El build tiene cambios sin confirmar.",
};

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap gap-x-3 py-1">
      <dt className="w-44 text-sm text-text-muted">{label}</dt>
      <dd className="break-all font-mono text-sm text-text">{value}</dd>
    </div>
  );
}

export function AdminDiagnosticsPage() {
  const { data, isPending, isError } = useApiBuildInfoQuery();
  return (
    <>
      <SeoHead noIndex title="Diagnóstico — Administración" />
      <h2 className="mt-8 font-display text-xl font-semibold text-text">
        Identidad del despliegue
      </h2>

      <h3 className="mt-6 text-sm font-semibold text-text">Sitio web (Vercel)</h3>
      <dl className="mt-2">
        <Row label="Commit" value={__WEB_BUILD_SHA__} />
      </dl>

      <h3 className="mt-6 text-sm font-semibold text-text">API (Railway)</h3>
      {isPending && (
        <StatusMessage variant="loading" message="Cargando el diagnóstico de la API." />
      )}
      {isError && (
        <StatusMessage variant="error" message="No se pudo leer el diagnóstico de la API." />
      )}
      {data && (
        <>
          <dl className="mt-2">
            <Row label="Commit" value={data.sha ?? "desconocido"} />
            <Row label="Origen" value={data.shaSource} />
            <Row label="Commit de la plataforma" value={data.platformSha ?? "—"} />
            <Row label="Commit del manifiesto" value={data.fileSha ?? "—"} />
            <Row
              label="Árbol verificado"
              value={data.treeVerified === null ? "desconocido" : data.treeVerified ? "sí" : "no"}
            />
            <Row
              label="Cambios sin confirmar"
              value={data.dirty === null ? "desconocido" : data.dirty ? "sí" : "no"}
            />
            <Row label="Generado" value={data.builtAt ?? "desconocido"} />
            <Row label="Versión" value={data.version} />
            <Row label="Entorno" value={`${data.appEnv} (NODE_ENV=${data.nodeEnv})`} />
            <Row
              label="Modos"
              value={`sandbox=${data.sandboxMode} pagos=${data.paymentsMode} arca=${data.arcaMode}`}
            />
          </dl>
          {data.warnings.length > 0 && (
            <ul className="mt-4 list-disc pl-5 text-sm text-danger" role="alert">
              {data.warnings.map((code) => (
                <li key={code}>{WARNING_LABELS[code] ?? code}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
