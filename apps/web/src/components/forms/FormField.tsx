import { useId, useState } from "react";
import type { InputHTMLAttributes } from "react";

interface FormFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  error?: string;
  /** Persistent help text (e.g. the password policy), read by screen readers with the field. */
  hint?: string;
  /** Adds a show/hide toggle — only meaningful together with type="password". */
  toggleVisibility?: boolean;
  /** RF-01: shows a red asterisk on a required field (opt-in, so the
   * forms that do not use the «(*)» legend keep their look). */
  requiredMark?: boolean;
  /** RF-01: shows «(opcional)» next to the label. */
  optionalMark?: boolean;
}

// Shared by Login/Register/Profile/Checkout — one place wiring aria-invalid/
// aria-describedby correctly (§52: errors must be programmatically
// associated with inputs) rather than ad hoc copies of it.
export function FormField({
  label,
  error,
  hint,
  toggleVisibility,
  requiredMark,
  optionalMark,
  type,
  className,
  ...inputProps
}: FormFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ");
  const [visible, setVisible] = useState(false);
  const resolvedType = toggleVisibility ? (visible ? "text" : "password") : type;

  return (
    <div className={className}>
      {/* The asterisk is CSS (::after): visible, but not part of the field's
          name; `required` already makes screen readers say «obligatorio». */}
      <label
        htmlFor={id}
        className={`mb-1.5 block text-sm font-medium text-text ${requiredMark ? "after:ml-0.5 after:font-semibold after:text-danger after:content-['*']" : ""}`}
      >
        {label}
        {optionalMark && (
          <>
            {" "}
            <span className="font-normal text-text-muted">(opcional)</span>
          </>
        )}
      </label>
      <div className="relative">
        <input
          id={id}
          type={resolvedType}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy || undefined}
          className={`w-full rounded-md border bg-surface-muted px-4 py-2.5 text-text placeholder:text-text-muted focus-visible:border-primary ${
            error ? "border-2 border-danger" : "border-border"
          } ${toggleVisibility ? "pr-20" : ""}`}
          {...inputProps}
        />
        {toggleVisibility && (
          <button
            type="button"
            onClick={() => setVisible((prev) => !prev)}
            className="absolute right-1 top-1/2 inline-flex min-h-9 -translate-y-1/2 items-center rounded px-2 text-sm font-medium text-text-muted hover:text-primary"
          >
            {visible ? "Ocultar" : "Mostrar"}
          </button>
        )}
      </div>
      {hint && (
        <p id={hintId} className="mt-1.5 text-xs text-text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="mt-1.5 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
