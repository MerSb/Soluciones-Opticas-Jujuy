import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import logo from "../../assets/brand/logo.webp";
import logo2x from "../../assets/brand/logo-2x.webp";
import { WhatsAppButton } from "../ui/WhatsAppButton";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { useCurrentUserQuery } from "../../services/queries/auth";
import { CartLink } from "../cart/CartLink";

interface NavItem {
  to: string;
  label: string;
  /** Exact-pathname match only (like NavLink's `end`) — otherwise a pathname-prefix match. */
  end?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Inicio", end: true },
  { to: "/products", label: "Anteojos" },
  { to: "/products?category=promociones", label: "Promociones" },
  { to: "/accesorios", label: "Accesorios" },
  { to: "/brands", label: "Marcas" },
  { to: "/about", label: "Nosotros" },
  { to: "/branches", label: "Sucursales" },
  { to: "/contact", label: "Contacto" },
];

// Plain <Link>, not <NavLink> — NavLink's own `isActive` ignores the
// query string in `to` entirely (it only ever compares pathnames), so
// "Anteojos" (/products) and "Promociones" (/products?category=
// promociones) both matched "active" on *any* /products URL regardless
// of the actual category filter, including plain /products with no
// filter at all (a real bug this step's live nav-state check caught,
// not a hypothetical). This computes active state itself: an item whose
// `to` carries a query string only counts as active when the current
// URL's search matches it exactly; a plain item (no query in `to`)
// still matches on pathname alone, same as before — so "Anteojos"
// staying lit up while specifically viewing the Promociones filter is
// still expected (a real subset of "Anteojos"), it just no longer runs
// in reverse.
function isNavItemActive(item: NavItem, pathname: string, search: string): boolean {
  const [itemPath, itemSearch] = item.to.split("?");
  const pathMatches = item.end ? pathname === itemPath : pathname.startsWith(itemPath!);
  if (!pathMatches) return false;
  if (itemSearch) return search === `?${itemSearch}`;
  return true;
}

// The underline is a ::after pseudo-element scaled from 0, not a
// layout-affecting border, so hover/active never shifts surrounding
// text (§16 — "do not animate text position").
// lg–xl only: the admin/account links shrink to 44px icons (same links,
// same names via aria-label) so the header never outgrows the viewport —
// with «Administración» it was 1129 px wide at 1024 (D-2).
function HeaderIconLink({
  to,
  label,
  children,
  icon,
}: {
  to: string;
  label: string;
  children: string;
  icon: "admin" | "user";
}) {
  return (
    <Link
      to={to}
      aria-label={label}
      title={label}
      className="hidden items-center justify-center whitespace-nowrap rounded-md text-sm font-semibold text-text-muted transition-colors hover:text-primary sm:flex lg:h-11 lg:w-11 xl:h-auto xl:w-auto"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="hidden h-6 w-6 lg:block xl:hidden"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {icon === "admin" ? (
          <>
            <circle cx="12" cy="12" r="3" />
            <path d="M12 2.5v2.6M12 18.9v2.6M4.7 4.7l1.8 1.8M17.5 17.5l1.8 1.8M2.5 12h2.6M18.9 12h2.6M4.7 19.3l1.8-1.8M17.5 6.5l1.8-1.8" />
          </>
        ) : (
          <>
            <circle cx="12" cy="8" r="3.5" />
            <path d="M4.5 20c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5" />
          </>
        )}
      </svg>
      <span className="lg:hidden xl:inline">{children}</span>
    </Link>
  );
}

function navLinkClassName(isActive: boolean): string {
  return `relative whitespace-nowrap py-1 text-sm font-semibold text-text-muted transition-colors after:absolute after:inset-x-0 after:-bottom-0.5 after:h-0.5 after:origin-left after:scale-x-0 after:bg-primary after:transition-transform after:duration-200 hover:text-text hover:after:scale-x-100 ${
    isActive ? "text-primary after:scale-x-100" : ""
  }`;
}

export function Header() {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const location = useLocation();
  const { data: currentUser } = useCurrentUserQuery();
  // Never role or the user's id here — just enough to switch the label
  // (§30 of the auth brief).
  const accountLink = currentUser
    ? { to: "/account", label: "Mi cuenta" }
    : { to: "/login", label: "Ingresar" };

  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 xl:gap-6 py-2 sm:px-6 sm:py-4 lg:px-6 xl:px-8">
        {/* The real logo — a self-contained round badge (its own teal
            background + the "Soluciones Ópticas" wordmark baked in), so
            no separate text label is rendered alongside it; that would
            just repeat the wordmark the image already carries. The
            image's own `alt` supplies the link's accessible name. */}
        <Link to="/" className="shrink-0">
          <img
            src={logo}
            srcSet={`${logo} 1x, ${logo2x} 2x`}
            alt="Soluciones Ópticas — Inicio"
            width={64}
            height={64}
            className="h-11 w-11 rounded-full sm:h-14 sm:w-14 xl:h-16 xl:w-16"
          />
        </Link>

        {/* lg:, not md: — with "Promociones" and the theme switcher
            added, 7 nav items plus the logo don't fit until 1024px;
            tablet portrait (768–1023px) now gets the hamburger menu
            instead of a squeezed inline nav, the same pattern phones
            already used (confirmed live — see the header wrap fix
            history in FRONTEND_ARCHITECTURE.md). */}
        <nav aria-label="Principal" className="hidden lg:block">
          {/* gap-3/xl:gap-5 (was 5/7): "Accesorios" (ADR-0028) is the 8th
              item — measured live, the wider gaps left the nav touching
              "Administración" for an admin at 1024px and ≥1280px. */}
          <ul className="flex gap-2 xl:gap-4 2xl:gap-5">
            {NAV_ITEMS.map((item) => {
              const isActive = isNavItemActive(item, location.pathname, location.search);
              return (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    aria-current={isActive ? "page" : undefined}
                    className={navLinkClassName(isActive)}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="flex items-center gap-3 lg:gap-2 xl:gap-3">
          {currentUser?.role === "ADMIN" && (
            <HeaderIconLink to="/admin/products" label="Administración" icon="admin">
              Administración
            </HeaderIconLink>
          )}
          <HeaderIconLink to={accountLink.to} label={accountLink.label} icon="user">
            {accountLink.label}
          </HeaderIconLink>

          <CartLink />

          <ThemeSwitcher />

          {/* Doubles as the "WhatsApp icon/action" and the "Escribinos"
              CTA the brief lists separately — WhatsAppButton already
              renders both the icon and the label together, so a second
              icon-only WhatsApp link next to it would just point at the
              same destination twice.

              xl:, not lg: — adding "Promociones" and the theme switcher
              cuts into the width budget the lg: CTA relied on before
              (same class of issue as the earlier 768px wrap bug), so
              this waits one breakpoint further pending a live width
              check; WhatsApp stays reachable via the Hero's own CTA in
              the meantime. */}
          <div className="hidden xl:block">
            <WhatsAppButton message="Hola, quisiera hacer una consulta.">Escribinos</WhatsAppButton>
          </div>
          {/* Below xl the labelled button doesn't fit: the same action as
              a 44px icon, always visible (audit point 18). */}
          <div className="xl:hidden">
            <WhatsAppButton compact message="Hola, quisiera hacer una consulta.">
              Escribinos por WhatsApp
            </WhatsAppButton>
          </div>

          <button
            type="button"
            className="rounded-md p-2 text-text lg:hidden"
            aria-expanded={isMenuOpen}
            aria-controls="mobile-nav"
            onClick={() => setIsMenuOpen((open) => !open)}
          >
            <span className="sr-only">{isMenuOpen ? "Cerrar menú" : "Abrir menú"}</span>
            {isMenuOpen ? (
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="h-6 w-6"
                fill="none"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18 18 6M6 6l12 12"
                />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="h-6 w-6"
                fill="none"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 6h16M4 12h16M4 18h16"
                />
              </svg>
            )}
          </button>
        </div>
      </div>

      {isMenuOpen && (
        <nav
          id="mobile-nav"
          aria-label="Principal"
          className="border-t border-border lg:hidden [animation:hero-fade-up_0.25s_ease-out_both]"
        >
          <ul className="flex flex-col gap-1 px-4 py-4">
            {NAV_ITEMS.map((item) => {
              const isActive = isNavItemActive(item, location.pathname, location.search);
              return (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => setIsMenuOpen(false)}
                    className={`block rounded-md px-3 py-2 text-base ${
                      isActive ? "bg-surface-muted text-primary" : "text-text"
                    }`}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
            {currentUser?.role === "ADMIN" && (
              <li>
                <Link
                  to="/admin/products"
                  onClick={() => setIsMenuOpen(false)}
                  className="block rounded-md px-3 py-2 text-base text-text"
                >
                  Administración
                </Link>
              </li>
            )}
            <li>
              <Link
                to={accountLink.to}
                onClick={() => setIsMenuOpen(false)}
                className="block rounded-md px-3 py-2 text-base text-text"
              >
                {accountLink.label}
              </Link>
            </li>
            <li className="mt-2">
              <WhatsAppButton message="Hola, quisiera hacer una consulta.">
                Escribinos
              </WhatsAppButton>
            </li>
          </ul>
        </nav>
      )}
    </header>
  );
}
