import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { cx } from "./ui";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const QUICK = [[1, "+1 month"], [3, "+3 months"], [6, "+6 months"], [12, "+1 year"]];
const pad = (n) => String(n).padStart(2, "0");
const sameDay = (a, b) => a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const show = (d) => `${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;

// like XUI: a calendar pops up to pick the day / month / year; quick buttons add months to the current date (or to today when it is past)
export function DatePick({ value, onChange, testid, quick, clearLabel, placeholder = "Pick a date" }) {
  const cur = value ? new Date(value) : null;
  const [pos, setPos] = useState(null);
  const [view, setView] = useState(() => cur || new Date());
  const btn = useRef(null);
  const pop = useRef(null);
  useEffect(() => {
    if (!pos) return undefined;
    const out = (e) => { if (!pop.current?.contains(e.target) && !btn.current?.contains(e.target)) setPos(null); };
    const esc = (e) => { if (e.key === "Escape") { e.stopImmediatePropagation(); setPos(null); } };
    document.addEventListener("mousedown", out);
    window.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", out); window.removeEventListener("keydown", esc, true); };
  }, [pos]);
  const open = () => {
    if (pos) return setPos(null);
    const r = btn.current.getBoundingClientRect();
    const h = 420;
    setView(cur || new Date());
    setPos(window.innerWidth < 640 ? { sheet: true } : { left: Math.min(r.left, window.innerWidth - 312), top: r.bottom + h > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4 });
  };
  const keepTime = (d) => { const t = cur || new Date(new Date().setHours(23, 59, 0, 0)); d.setHours(t.getHours(), t.getMinutes(), 0, 0); return d; };
  const pick = (d) => onChange(keepTime(d).toISOString());
  const add = (m) => { const base = cur && cur > new Date() ? new Date(cur) : keepTime(new Date()); base.setMonth(base.getMonth() + m); setView(base); onChange(base.toISOString()); };
  const setTime = (t) => { const [hh, mm] = t.split(":").map(Number); const d = new Date(cur || new Date()); d.setHours(hh || 0, mm || 0, 0, 0); onChange(d.toISOString()); };
  const y = view.getFullYear(), m = view.getMonth();
  const first = (new Date(y, m, 1).getDay() + 6) % 7;
  const cells = Array.from({ length: 42 }, (_, i) => new Date(y, m, i - first + 1));
  const years = Array.from({ length: 16 }, (_, i) => new Date().getFullYear() - 5 + i);
  const go = (dm) => setView(new Date(y, m + dm, 1));
  const today = new Date();
  return (
    <>
      <button type="button" ref={btn} onClick={open} data-testid={testid}
        className="h-9 w-full px-3 rounded-md border border-white/10 bg-side text-left text-xs font-mono flex items-center gap-2 hover:border-white/25 transition-colors">
        <CalendarDays className="w-3.5 h-3.5 text-orange-300 shrink-0" />
        <span className={cx("truncate", cur ? "text-slate-100" : "text-slate-500")} data-testid={`${testid}-value`}>{cur ? show(cur) : placeholder}</span>
      </button>
      {pos && createPortal(
        <div className={cx("fixed z-[80]", pos.sheet && "inset-0 bg-black/60 flex items-end")} style={pos.sheet ? undefined : { left: pos.left, top: pos.top }}>
          <div ref={pop} data-testid={`${testid}-calendar`} className={cx("rise bg-side border border-white/15 shadow-2xl p-3 space-y-3", pos.sheet ? "w-full rounded-t-xl pb-6" : "w-[304px] rounded-lg")}>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => go(-1)} className="p-1.5 rounded hover:bg-white/10 text-slate-300" data-testid={`${testid}-prev`}><ChevronLeft className="w-4 h-4" /></button>
              <select value={m} onChange={(e) => setView(new Date(y, Number(e.target.value), 1))} data-testid={`${testid}-month`} className="flex-1 h-8 rounded bg-surface border border-white/10 text-xs px-1">
                {MONTHS.map((n, i) => <option key={n} value={i}>{n}</option>)}
              </select>
              <select value={y} onChange={(e) => setView(new Date(Number(e.target.value), m, 1))} data-testid={`${testid}-year`} className="w-20 h-8 rounded bg-surface border border-white/10 text-xs px-1">
                {(years.includes(y) ? years : [...years, y].sort()).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <button type="button" onClick={() => go(1)} className="p-1.5 rounded hover:bg-white/10 text-slate-300" data-testid={`${testid}-next`}><ChevronRight className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {DAYS.map((d) => <div key={d} className="text-[10px] uppercase text-slate-500 py-1">{d}</div>)}
              {cells.map((d) => (
                <button type="button" key={d.toISOString()} onClick={() => pick(d)} data-testid={`${testid}-day-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`}
                  className={cx("h-9 sm:h-8 rounded text-xs font-mono transition-colors", sameDay(d, cur) ? "bg-orange-600 text-white" : d.getMonth() === m ? "text-slate-200 hover:bg-white/10" : "text-slate-600 hover:bg-white/5",
                    sameDay(d, today) && !sameDay(d, cur) && "ring-1 ring-orange-400/60")}>{d.getDate()}</button>
              ))}
            </div>
            {quick && (
              <div className="grid grid-cols-4 gap-1">
                {QUICK.map(([n, l]) => <button type="button" key={n} onClick={() => add(n)} data-testid={`${testid}-add-${n}`} className="h-8 rounded border border-white/10 text-[11px] text-slate-300 hover:border-orange-400/60 hover:text-orange-200 transition-colors">{l}</button>)}
              </div>
            )}
            <div className="flex items-center gap-2">
              <input type="time" value={cur ? `${pad(cur.getHours())}:${pad(cur.getMinutes())}` : ""} disabled={!cur} onChange={(e) => e.target.value && setTime(e.target.value)} data-testid={`${testid}-time`}
                className="h-8 w-24 rounded bg-surface border border-white/10 text-xs font-mono px-2 disabled:opacity-40" />
              {clearLabel && cur && <button type="button" onClick={() => onChange(null)} data-testid={`${testid}-clear`} className="inline-flex items-center gap-1 text-[11px] text-amber-300 hover:text-amber-200"><X className="w-3 h-3" />{clearLabel}</button>}
              <button type="button" onClick={() => setPos(null)} data-testid={`${testid}-done`} className="ml-auto h-8 px-3 rounded bg-orange-600 hover:bg-orange-500 text-xs font-semibold text-white transition-colors">Concluído</button>
            </div>
          </div>
        </div>, document.body)}
    </>
  );
}
