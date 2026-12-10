import { Input, cx } from "../ui";

// scheduled restart of a channel (like XUI): chosen days at a chosen time, in the panel's time zone
export const DAYS = [["Monday", "Mon"], ["Tuesday", "Tue"], ["Wednesday", "Wed"], ["Thursday", "Thu"], ["Friday", "Fri"], ["Saturday", "Sat"], ["Sunday", "Sun"]];
const ALL = DAYS.map(([d]) => d);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const restartOn = (v) => !!(v && Array.isArray(v.days) && v.days.length);

export function restartText(v) {
  if (!restartOn(v)) return "";
  const days = v.days.length === 7 ? "every day" : DAYS.filter(([d]) => v.days.includes(d)).map(([, s]) => s).join(", ");
  return `${days} at ${v.at || "?"}`;
}

// what is wrong with the schedule (null = fine); no day = no scheduled restart
export const restartProblem = (v) => (!restartOn(v) ? null : !TIME.test(v.at || "") ? "Auto restart: enter the time as HH:MM (00:00 to 23:59)" : null);

export function AutoRestartField({ value, onChange, testid = "field-auto_restart" }) {
  const v = restartOn(value) ? value : { days: [], at: value?.at || "04:00" };
  const setDays = (days) => onChange(days.length ? { days: ALL.filter((d) => days.includes(d)), at: v.at || "04:00" } : {});
  const err = restartProblem(v);
  return (
    <div className="space-y-2" data-testid={testid}>
      <div className="flex flex-wrap items-center gap-1.5">
        {DAYS.map(([d, s]) => {
          const on = v.days.includes(d);
          return (
            <button type="button" key={d} data-testid={`${testid}-day-${s.toLowerCase()}`} onClick={() => setDays(on ? v.days.filter((x) => x !== d) : [...v.days, d])}
              className={cx("px-2.5 h-7 rounded-md text-[11px] font-mono border transition-colors", on ? "bg-orange-600/25 border-orange-500/50 text-orange-200" : "border-white/10 text-slate-400 hover:text-slate-200")}>{s}</button>
          );
        })}
        <button type="button" data-testid={`${testid}-every-day`} onClick={() => setDays(v.days.length === 7 ? [] : ALL)}
          className="px-2.5 h-7 rounded-md text-[11px] border border-white/10 text-slate-300 hover:bg-white/5 transition-colors">{v.days.length === 7 ? "None" : "Every day"}</button>
        <div className="w-20">
          <Input className="h-7 text-center disabled:opacity-50" value={v.at || ""} placeholder="04:00" maxLength={5} inputMode="numeric" disabled={!v.days.length}
            aria-label="Horário de reinício (HH:MM, 24 h)" data-testid={`${testid}-time`} onChange={(e) => onChange({ days: v.days, at: e.target.value.trim() })} />
        </div>
        <span className="text-[11px] text-slate-500">HH:MM, 24 h</span>
      </div>
      <p className="text-[11px] text-slate-500" data-testid={`${testid}-summary`}>
        {!restartOn(v) ? "No scheduled restart." : err ? "" : `Restarts ${restartText(v)} (panel time zone).`}
      </p>
      {err && <p className="text-[11px] text-red-300" data-testid={`${testid}-error`}>{err}</p>}
    </div>
  );
}
