import React from "react";

export function Section({
  title,
  children,
  aside,
  defaultOpen = true,
}: {
  title: string;
  children: React.ReactNode;
  aside?: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <section className={`ui-section${open ? "" : " is-closed"}`}>
      <header className="ui-section__head">
        <button type="button" className="ui-section__toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="ui-chevron" aria-hidden />
          {title}
        </button>
        {aside}
      </header>
      {open && <div className="ui-section__body">{children}</div>}
    </section>
  );
}

export function Field({ label, hint, children }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="ui-field">
      <div className="ui-field__label">
        <span>{label}</span>
        {hint !== undefined && <span className="ui-field__hint">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  log = false,
  format = (v: number) => String(v),
  onChange,
  disabled,
}: {
  label: React.ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  log?: boolean;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  // Logarithmic sliders map [0, 1000] onto [min, max].
  const toPos = (v: number) => (log ? (Math.log(v / min) / Math.log(max / min)) * 1000 : v);
  const fromPos = (p: number) => {
    if (!log) return p;
    const v = min * Math.pow(max / min, p / 1000);
    const mag = Math.pow(10, Math.floor(Math.log10(v)) - 1);
    return Math.round(v / mag) * mag;
  };
  return (
    <Field label={label} hint={format(value)}>
      <input
        className="ui-range"
        type="range"
        min={log ? 0 : min}
        max={log ? 1000 : max}
        step={log ? 1 : step}
        value={toPos(value)}
        disabled={disabled}
        onChange={(e) => onChange(fromPos(parseFloat(e.target.value)))}
      />
    </Field>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: React.ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={`ui-toggle${disabled ? " is-disabled" : ""}`}>
      <span className="ui-toggle__text">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="ui-toggle__track" aria-hidden />
    </label>
  );
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  size = "md",
}: {
  value: T;
  options: { value: T; label: React.ReactNode; title?: string }[];
  onChange: (v: T) => void;
  size?: "sm" | "md";
}) {
  return (
    <div className={`ui-segmented ui-segmented--${size}`} role="radiogroup">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          className={o.value === value ? "is-active" : ""}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Chip({
  active,
  color,
  onClick,
  children,
  count,
}: {
  active: boolean;
  color?: string;
  onClick: () => void;
  children: React.ReactNode;
  count?: number;
}) {
  return (
    <button type="button" className={`ui-chip${active ? " is-active" : ""}`} onClick={onClick} aria-pressed={active}>
      {color && <span className="ui-dot" style={{ background: color }} />}
      {children}
      {count !== undefined && <span className="ui-chip__count">{count.toLocaleString()}</span>}
    </button>
  );
}

export function Button({
  children,
  onClick,
  variant = "default",
  disabled,
  title,
  type = "button",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: "default" | "primary" | "ghost" | "danger";
  disabled?: boolean;
  title?: string;
  type?: "button" | "submit";
}) {
  return (
    <button type={type} className={`ui-btn ui-btn--${variant}`} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

export function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "good" | "warn" | "bad" }) {
  return (
    <div className={`ui-stat${tone ? ` ui-stat--${tone}` : ""}`}>
      <div className="ui-stat__value">{value}</div>
      <div className="ui-stat__label">{label}</div>
    </div>
  );
}

export function KeyValue({ rows }: { rows: [React.ReactNode, React.ReactNode][] }) {
  return (
    <dl className="ui-kv">
      {rows.map(([k, v], i) => (
        <React.Fragment key={i}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

export function Note({ tone = "info", children }: { tone?: "info" | "warn"; children: React.ReactNode }) {
  return <div className={`ui-note ui-note--${tone}`}>{children}</div>;
}
