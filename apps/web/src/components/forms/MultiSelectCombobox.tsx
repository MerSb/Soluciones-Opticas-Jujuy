import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

// A multi-select with search (RF-22). Trigger button + panel with a search
// box and a listbox of checkable options; the chosen ones are shown as chips
// that can be removed one by one. Generic: it knows nothing about colors.
// Keyboard: ↑ ↓ Home End move, Enter toggles (Space too while the search
// box is empty — otherwise it is a space in the text), Escape closes and
// gives the focus back to the button, Tab leaves.

export interface MultiSelectOption {
  value: string;
  label: string;
  /** E.g. how many variants have it. */
  count?: number;
  /** Decorative (aria-hidden) swatch shown before the label. */
  swatch?: ReactNode;
}

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

const CONTROL =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1";

export function MultiSelectCombobox({
  label,
  options,
  value,
  onChange,
  loading = false,
  emptyText = "Sin resultados.",
}: {
  label: string;
  options: readonly MultiSelectOption[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  loading?: boolean;
  emptyText?: string;
}) {
  const uid = useId();
  const panelId = `${uid}-panel`;
  const listId = `${uid}-list`;
  const optionId = (index: number) => `${uid}-opt-${index}`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const chosen = useMemo(() => new Set(value), [value]);
  const results = useMemo(() => {
    const needle = normalize(query);
    return needle ? options.filter((o) => normalize(o.label).includes(needle)) : [...options];
  }, [options, query]);
  const safeActive = Math.min(active, Math.max(0, results.length - 1));

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    function onPointerDown(event: MouseEvent | TouchEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    document.getElementById(optionId(safeActive))?.scrollIntoView?.({ block: "nearest" });
  }, [open, safeActive]);

  function toggle(optionValue: string) {
    onChange(
      chosen.has(optionValue) ? value.filter((v) => v !== optionValue) : [...value, optionValue],
    );
  }

  function close(returnFocus: boolean) {
    setOpen(false);
    setQuery("");
    if (returnFocus) triggerRef.current?.focus();
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const last = results.length - 1;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive(safeActive >= last ? 0 : safeActive + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive(safeActive <= 0 ? Math.max(0, last) : safeActive - 1);
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(Math.max(0, last));
        break;
      case "Enter":
        event.preventDefault();
        if (results[safeActive]) toggle(results[safeActive].value);
        break;
      case " ":
        if (query === "" && results[safeActive]) {
          event.preventDefault();
          toggle(results[safeActive].value);
        }
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      default:
    }
  }

  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  const resultsAllChosen = results.length > 0 && results.every((o) => chosen.has(o.value));

  return (
    <div
      ref={rootRef}
      className="relative flex flex-col gap-1 text-xs text-text-muted"
      onBlur={(event) => {
        // Tab (or any focus move) out of the whole control closes the panel.
        if (open && !rootRef.current?.contains(event.relatedTarget as Node | null)) {
          if (event.relatedTarget) close(false);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.preventDefault();
            close(true);
          }
        }}
        onClick={() => (open ? close(false) : setOpen(true))}
        className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-border bg-surface-muted px-3 py-2 text-left text-sm text-text ${CONTROL}`}
      >
        <span>{value.length > 0 ? `${label} (${value.length})` : label}</span>
        <span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>

      {open && (
        <div
          id={panelId}
          role="group"
          aria-label={`Elegir ${label.toLowerCase()}`}
          onKeyDown={(event) => {
            // Escape from anywhere in the panel (search box, «Seleccionar…»,
            // «Limpiar») closes it and gives the focus back to the button.
            if (event.key === "Escape") {
              event.preventDefault();
              close(true);
            }
          }}
          className="absolute left-0 right-0 top-full z-20 mt-1 space-y-2 rounded-md border border-border bg-surface p-2 text-sm text-text shadow-lg"
        >
          <input
            ref={searchRef}
            type="text"
            role="combobox"
            aria-label={`Buscar ${label.toLowerCase()}`}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={results.length > 0 ? optionId(safeActive) : undefined}
            autoComplete="off"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onSearchKeyDown}
            className={`min-h-11 w-full rounded-md border border-border bg-surface-muted px-3 py-2 text-sm text-text placeholder:text-text-muted ${CONTROL}`}
            placeholder="Buscar…"
          />
          <ul
            id={listId}
            role="listbox"
            aria-label={label}
            aria-multiselectable="true"
            className="max-h-60 overflow-y-auto"
          >
            {results.map((option, index) => {
              const selected = chosen.has(option.value);
              return (
                <li
                  key={option.value}
                  id={optionId(index)}
                  role="option"
                  aria-selected={selected}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setActive(index);
                    toggle(option.value);
                  }}
                  className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 py-2 ${
                    index === safeActive
                      ? "bg-primary/10 ring-1 ring-primary"
                      : "hover:bg-surface-muted"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border text-xs font-bold ${
                      selected
                        ? "border-primary bg-primary text-surface"
                        : "border-border bg-surface"
                    }`}
                  >
                    {selected ? "✓" : ""}
                  </span>
                  {option.swatch}
                  <span className="min-w-0 flex-1 break-words">{option.label}</span>
                  {option.count !== undefined && (
                    <span className="shrink-0 text-xs text-text-muted">{option.count}</span>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="sr-only" aria-live="polite">
            {`${results.length} resultados, ${value.length} elegidos`}
          </p>
          {loading && <p className="px-1 text-text-muted">Cargando…</p>}
          {!loading && results.length === 0 && <p className="px-1 text-text-muted">{emptyText}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={results.length === 0 || resultsAllChosen}
              onClick={() => {
                onChange([...value, ...results.map((o) => o.value).filter((v) => !chosen.has(v))]);
                // The button disables itself: keep the focus inside the panel.
                searchRef.current?.focus();
              }}
              className={`min-h-11 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text hover:bg-surface-muted disabled:opacity-60 ${CONTROL}`}
            >
              Seleccionar los {results.length} resultados
            </button>
            <button
              type="button"
              disabled={value.length === 0}
              onClick={() => {
                onChange([]);
                searchRef.current?.focus();
              }}
              className={`min-h-11 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text hover:bg-surface-muted disabled:opacity-60 ${CONTROL}`}
            >
              Limpiar
            </button>
          </div>
        </div>
      )}

      {value.length > 0 && (
        <ul aria-label={`${label} elegidos`} className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <li
              key={v}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-xs text-text"
            >
              {labelOf(v)}
              <button
                type="button"
                aria-label={`Quitar ${labelOf(v)}`}
                onClick={() => onChange(value.filter((x) => x !== v))}
                className={`inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-surface-muted ${CONTROL}`}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
