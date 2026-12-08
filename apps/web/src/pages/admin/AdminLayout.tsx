import { useEffect } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Container } from "../../components/ui/Container";
import type { AdminAlertCountersDto } from "@soluciones-opticas/shared";
import { useAdminAlertCounters } from "../../services/queries/admin-alerts";
import { useCurrentUserQuery, useLogoutMutation } from "../../services/queries/auth";
import { useFiscalCapabilities, useFiscalPending } from "../../services/queries/admin-fiscal";

// Pending-invoice count next to «Facturación». It exists only for admins with
// the fiscal permission: without it no fiscal request is ever made.
function FiscalNavBadge() {
  const caps = useFiscalCapabilities();
  const counter = useFiscalPending(caps.data?.fiscalAccess === true);
  const pending = counter.data?.pending ?? 0;
  if (pending <= 0) return null;
  return (
    <span
      className="ml-1.5 inline-block min-w-5 rounded-full bg-primary px-1.5 text-center text-xs font-semibold text-surface"
      aria-label={`${pending} pedidos pagados sin comprobante`}
      data-testid="fiscal-nav-badge"
    >
      {pending}
    </span>
  );
}

// The alerts entry's summary, read by screen readers through its live region.
// Silent when there is nothing to attend.
function alertsSummary(counters: AdminAlertCountersDto): string | null {
  const parts: string[] = [];
  if (counters.unread > 0 || counters.pendingPreparation > 0) {
    parts.push(
      `${counters.unread} sin leer`,
      `${counters.pendingPreparation} por preparar o entregar`,
    );
  }
  if (counters.paymentAnomalies > 0) {
    parts.push(`${counters.paymentAnomalies} anomalías de pago sin reconocer`);
  }
  return parts.length > 0 ? ` (${parts.join(" · ")})` : null;
}

const NAV_ITEMS = [
  { to: "/admin", label: "Dashboard", end: true },
  { to: "/admin/products", label: "Productos" },
  { to: "/admin/brands", label: "Marcas" },
  { to: "/admin/categories", label: "Categorías" },
  { to: "/admin/lens-types", label: "Cristales" },
  { to: "/admin/lens-treatments", label: "Tratamientos" },
  { to: "/admin/shipping", label: "Envíos" },
  { to: "/admin/promotions", label: "Promociones" },
  { to: "/admin/orders", label: "Pedidos online" },
  { to: "/admin/alerts", label: "Alertas" },
  { to: "/admin/online-sales", label: "Ventas online" },
  { to: "/admin/invoicing", label: "Facturación" },
  { to: "/admin/diagnostics", label: "Diagnóstico" },
];

// Same top-nav-over-content shell as AccountLayout — no dense sidebar
// dashboard was ever asked for, and there are only three resources to
// manage in this phase (Products, Brands, Categories).
export function AdminLayout() {
  const { data: user } = useCurrentUserQuery();
  const alerts = useAdminAlertCounters();
  const navigate = useNavigate();
  const logout = useLogoutMutation();
  // Another admin page opens at its top, never at the scroll of the
  // previous one (after «Crear producto» it landed on the measurements).
  const { pathname } = useLocation();
  useEffect(() => {
    try {
      window.scrollTo({ top: 0 });
    } catch {
      // Not available (tests): nothing to scroll.
    }
  }, [pathname]);

  function handleLogout() {
    logout.mutate(undefined, { onSuccess: () => navigate("/", { replace: true }) });
  }

  return (
    <Container className="py-12">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-text">Panel de administración</h1>
          {user && <p className="mt-1 text-sm text-text-muted">Conectado como {user.email}</p>}
        </div>
        <button
          type="button"
          onClick={handleLogout}
          disabled={logout.isPending}
          className="text-sm font-medium text-text-muted hover:text-primary disabled:opacity-60"
        >
          Cerrar sesión
        </button>
      </div>

      <nav aria-label="Administración" className="mt-6 border-b border-border">
        <ul className="flex flex-wrap gap-1">
          {NAV_ITEMS.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `inline-block border-b-2 px-3 py-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary font-medium transition-colors ${
                    isActive
                      ? "border-primary text-primary"
                      : "border-transparent text-text-muted hover:text-text"
                  }`
                }
              >
                {item.label}
                {item.to === "/admin/alerts" && (
                  <span aria-live="polite" aria-atomic="true">
                    {alerts.data ? alertsSummary(alerts.data) : null}
                  </span>
                )}
                {item.to === "/admin/invoicing" && <FiscalNavBadge />}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mt-8">
        <Outlet />
      </div>
    </Container>
  );
}
