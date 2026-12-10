import { cx } from "../../ui";

// immutable update of a nested key: setIn(cfg, ["defaults", "cpu", "pct"], 85)
export function setIn(o, [k, ...rest], v) {
  return { ...o, [k]: rest.length ? setIn(o?.[k] || {}, rest, v) : v };
}

// small number box used inside a sentence ("CPU at [90] % for [5] min")
export function NumIn({ value, onChange, min, max, testid, w = "w-16" }) {
  return (
    <input type="number" inputMode="numeric" min={min} max={max} value={value ?? ""} data-testid={testid}
      onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}
      onBlur={(e) => onChange(Math.min(max, Math.max(min, Number(e.target.value) || min)))}
      className={cx(w, "mx-1 h-7 px-2 rounded bg-side border border-white/15 text-xs font-mono text-white text-center focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500")} />
  );
}

export function CardHead({ icon: Icon, title, sub, children, tone = "text-orange-300 bg-orange-500/10 border-orange-500/20" }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-white/5">
      <div className="flex items-start gap-3 min-w-0">
        <span className={cx("shrink-0 w-8 h-8 rounded-md border flex items-center justify-center", tone)}><Icon className="w-4 h-4" /></span>
        <div className="min-w-0">
          <h2 className="font-mono text-sm font-semibold text-slate-100">{title}</h2>
          {sub && <p className="text-[11px] text-slate-500 mt-0.5">{sub}</p>}
        </div>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export const ago = (ts) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min ago`;
  return `${Math.floor(s / 86400)} d ago`;
};
