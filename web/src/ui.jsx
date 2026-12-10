import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { X, Loader2, Check, Copy, AlertTriangle, ChevronUp, ChevronDown, Plus, HelpCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { createPortal } from "react-dom";

/* in-app link used inside tables and cards: jumps to the related item */
export function Go({ to, children, testid, className }) {
  if (!to) return <span className={className}>{children}</span>;
  return <Link to={to} data-testid={testid} onClick={(e) => e.stopPropagation()}
    className={cx("hover:underline underline-offset-2 decoration-dotted hover:text-orange-200 transition-colors", className)}>{children}</Link>;
}

export function Tabs({ tabs, value, onChange, testid }) {
  return (
    <div className="flex flex-wrap gap-1" data-testid={testid}>
      {tabs.map(([k, l, Icon]) => (
        <button key={k} data-testid={`${testid}-${k}`} onClick={() => onChange(k)}
          className={cx("inline-flex items-center gap-1.5 px-3 h-8 rounded-md text-xs font-medium transition-colors", value === k ? "bg-orange-600/20 text-orange-200" : "text-slate-400 hover:text-slate-200 hover:bg-white/5")}>
          {Icon && <Icon className="w-3.5 h-3.5" />}{l}
        </button>
      ))}
    </div>
  );
}

export const cx = (...a) => a.filter(Boolean).join(" ");

/* tooltip explicativo: ícone "?" com balão ao passar o mouse (ou foco), explica o que uma função faz */
export function Tip({ text, className }) {
  if (!text) return null;
  return (
    <span className={cx("group relative inline-flex items-center align-middle", className)} tabIndex={0} role="note" aria-label={text}>
      <HelpCircle className="w-3.5 h-3.5 text-slate-500 group-hover:text-orange-300 group-focus:text-orange-300 transition-colors cursor-help" />
      <span className="pointer-events-none absolute left-1/2 bottom-full z-[70] mb-1.5 -translate-x-1/2 w-max max-w-[260px] rounded-md bg-slate-900 border border-white/15 px-2.5 py-1.5 text-[11px] font-normal normal-case tracking-normal text-slate-200 leading-snug shadow-xl opacity-0 group-hover:opacity-100 group-focus:opacity-100 transition-opacity">
        {text}
      </span>
    </span>
  );
}

const BTN = {
  primary: "bg-orange-600 hover:bg-orange-500 active:bg-orange-700 text-white shadow-sm shadow-orange-500/20",
  secondary: "bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/10",
  danger: "bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/30",
  success: "bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30",
  ghost: "hover:bg-white/10 text-slate-300",
};

export function Button({ variant = "secondary", className, loading, children, icon: Icon, ...p }) {
  return (
    <button
      {...p}
      disabled={p.disabled || loading}
      className={cx("inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md text-xs font-semibold transition-[background-color,transform] duration-150 active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap", BTN[variant], className)}
    >
      {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : Icon ? <Icon className="w-3.5 h-3.5" /> : null}
      {children}
    </button>
  );
}

export function IconBtn({ icon: Icon, title, className, tone, ...p }) {
  const t = { danger: "hover:text-rose-300 hover:bg-rose-500/15", success: "hover:text-emerald-300 hover:bg-emerald-500/15" }[tone] || "hover:text-white hover:bg-white/10";
  return (
    <button title={title} aria-label={title} {...p} className={cx("h-7 w-7 inline-flex items-center justify-center rounded text-slate-400 transition-colors", t, className)}>
      <Icon className="w-3.5 h-3.5" />
    </button>
  );
}

const INPUT = "w-full h-9 px-3 rounded-md bg-side border border-white/15 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500 transition-colors";

export const Input = ({ className, ...p }) => <input {...p} className={cx(INPUT, "font-mono", className)} />;
export const Textarea = ({ className, ...p }) => <textarea {...p} className={cx(INPUT, "h-auto py-2 font-mono min-h-[72px] disabled:opacity-50 disabled:cursor-not-allowed", className)} />;
export function Select({ className, options = [], placeholder, ...p }) {
  return (
    <select {...p} className={cx(INPUT, "px-2", className)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Toggle({ checked, onChange, label, testid }) {
  return (
    <button type="button" data-testid={testid} onClick={() => onChange(!checked)} className="inline-flex items-center gap-2 text-xs text-slate-300 text-left leading-tight">
      <span className={cx("relative shrink-0 w-8 h-[18px] rounded-full transition-colors", checked ? "bg-orange-600" : "bg-slate-700")}>
        <span className={cx("absolute left-0 top-[2px] w-[14px] h-[14px] rounded-full bg-white transition-transform", checked ? "translate-x-[16px]" : "translate-x-[2px]")} />
      </span>
      <span className="min-w-0">{label ?? (checked ? "Ativado" : "Desativado")}</span>
    </button>
  );
}

// as="div" for fields holding several controls (a <label> would forward clicks on its text to the first one)
// tip: tooltip explicativo do campo (o que é e como preencher), exibido ao lado do rótulo
export const Field = ({ label, hint, tip, children, className, as: T = "label" }) => (
  <T className={cx("block", className)}>
    <span className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">{label}<Tip text={tip} /></span>
    {children}
    {hint && <span className="block text-[11px] text-slate-500 mt-1">{hint}</span>}
  </T>
);

const STATUS = {
  online: ["bg-emerald-500/10 text-emerald-400 border-emerald-500/30", "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)] animate-pulse"],
  online_warn: ["bg-yellow-400/10 text-yellow-300 border-yellow-400/40", "bg-yellow-300 shadow-[0_0_8px_rgba(253,224,71,0.6)] animate-pulse"],
  online_bad: ["bg-orange-500/10 text-orange-400 border-orange-500/40", "bg-orange-400 shadow-[0_0_8px_rgba(251,146,60,0.6)] animate-pulse"],
  active: ["bg-emerald-500/10 text-emerald-400 border-emerald-500/30", "bg-emerald-400"],
  enabled: ["bg-emerald-500/10 text-emerald-400 border-emerald-500/30", "bg-emerald-400"],
  down: ["bg-rose-500/10 text-rose-400 border-rose-500/30", "bg-rose-400"],
  offline: ["bg-rose-500/10 text-rose-400 border-rose-500/30", "bg-rose-400"],
  failed: ["bg-rose-500/10 text-rose-400 border-rose-500/30", "bg-rose-400"],
  scheduled: ["bg-orange-500/10 text-orange-300 border-orange-500/30", "bg-orange-400"],
  recording: ["bg-rose-500/10 text-rose-300 border-rose-500/30", "bg-rose-400 animate-pulse"],
  done: ["bg-emerald-500/10 text-emerald-400 border-emerald-500/30", "bg-emerald-400"],
  installing: ["bg-orange-500/10 text-orange-300 border-orange-500/30", "bg-orange-400 animate-pulse"],
  waiting: ["bg-amber-500/10 text-amber-300 border-amber-500/30", "bg-amber-400 animate-pulse"],
  pending: ["bg-slate-500/10 text-slate-400 border-slate-500/30", "bg-slate-500"],
  connecting: ["bg-orange-500/10 text-orange-300 border-orange-500/30", "bg-orange-400 animate-pulse"],
  restarting: ["bg-orange-500/10 text-orange-300 border-orange-500/30", "bg-orange-400 animate-pulse"],
  trial: ["bg-amber-500/10 text-amber-300 border-amber-500/30", "bg-amber-400"],
  expired: ["bg-slate-500/10 text-slate-400 border-slate-500/30", "bg-slate-500"],
  idle: ["bg-slate-500/10 text-slate-400 border-slate-500/30", "bg-slate-500"],
  disabled: ["bg-purple-500/10 text-purple-300 border-purple-500/30", "bg-purple-400"],
  stopped: ["bg-purple-500/10 text-purple-300 border-purple-500/30", "bg-purple-400"],
};

export function Status({ value, label, testid }) {
  const [b, d] = STATUS[value] || STATUS.idle;
  return (
    <span data-testid={testid} className={cx("inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-medium capitalize", b)}>
      <span className={cx("w-1.5 h-1.5 rounded-full", d)} />
      {label || value}
    </span>
  );
}

export const Card = ({ className, children, ...p }) => (
  <div {...p} className={cx("rounded-lg bg-surface border border-white/10", className)}>{children}</div>
);

const openModals = [];

export function Modal({ open, onClose, title, children, footer, wide, testid, top, full }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const me = {};
    openModals.push(me);
    const k = (e) => e.key === "Escape" && openModals[openModals.length - 1] === me && close.current();
    window.addEventListener("keydown", k);
    return () => { window.removeEventListener("keydown", k); openModals.splice(openModals.indexOf(me), 1); };
  }, [open]);
  if (!open) return null;
  // drawn on the page itself: inside a table row or an animated card it would be cut off or slide under the top bar (phones)
  return createPortal(
    <div className={cx("fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center", full ? "p-0 sm:p-6" : "p-3 sm:p-6")} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div data-testid={testid} className={cx("rise w-full bg-surface border-white/15 shadow-2xl flex flex-col", full ? "h-[100dvh] rounded-none border-0 sm:h-auto sm:max-h-[94vh] sm:rounded-xl sm:border" : "max-h-[92vh] rounded-xl border", wide ? (full ? "max-w-6xl" : "max-w-4xl") : "max-w-xl")}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <h3 className="font-mono text-sm font-semibold text-slate-100">{title}</h3>
          <IconBtn icon={X} title="Fechar" onClick={onClose} data-testid="modal-close-btn" />
        </div>
        {top && <div className="px-4 py-2 border-b border-white/10">{top}</div>}
        <div className={cx("overflow-y-auto space-y-4 flex-1", full ? "p-3 sm:p-5" : "p-5", top && "min-h-[50vh]")}>{children}</div>
        {footer && <div className="px-5 py-3 border-t border-white/10 flex justify-end gap-2">{footer}</div>}
      </div>
    </div>, document.body);
}

const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, tone = "ok") => {
    const id = Math.random();
    setItems((x) => [...x, { id, msg, tone }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] space-y-2 w-[min(360px,calc(100vw-2rem))]">
        {items.map((t) => (
          <div key={t.id} data-testid="toast" className={cx("toast-in flex items-start gap-2 px-3 py-2.5 rounded-lg border text-xs shadow-xl backdrop-blur-md",
            t.tone === "err" ? "bg-rose-950/90 border-rose-500/40 text-rose-200" : "bg-slate-900/95 border-emerald-500/30 text-slate-100")}>
            {t.tone === "err" ? <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" /> : <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
            <span>{t.msg}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useCopy() {
  const toast = useToast();
  return (text, what = "Copiado") => {
    const done = () => toast(what + " copiado para a área de transferência");
    // http:// panels (no secure context) have no navigator.clipboard: a hidden textarea + execCommand("copy")
    const legacy = () => {
      const t = document.createElement("textarea");
      t.value = text; t.readOnly = true;
      t.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0";
      document.body.appendChild(t); t.focus(); t.select(); t.setSelectionRange(0, text.length);
      let ok = false;
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      t.remove();
      if (ok) done(); else toast("Cópia bloqueada pelo navegador: selecione o link e copie manualmente", "err");
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, legacy);
    else legacy();
  };
}

export function CopyBtn({ text, what, testid }) {
  const copy = useCopy();
  return <IconBtn icon={Copy} title="Copiar" data-testid={testid} onClick={(e) => { e.stopPropagation(); copy(text, what); }} />;
}

export function Confirm({ open, title, message, onCancel, onConfirm, danger = true, busy }) {
  return (
    <Modal open={open} onClose={onCancel} title={title} testid="confirm-dialog"
      footer={<><Button onClick={onCancel} data-testid="confirm-cancel-btn">Cancelar</Button>
        <Button variant={danger ? "danger" : "primary"} loading={busy} onClick={onConfirm} data-testid="confirm-ok-btn">Confirmar</Button></>}>
      <p className="text-sm text-slate-300">{message}</p>
    </Modal>
  );
}

export function usePoll(fn, ms, deps = []) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let alive = true, back;
    // paused while the page is hidden (another app, phone asleep), refreshed as soon as it is shown again
    const tick = () => alive && document.visibilityState !== "hidden" && ref.current();
    ref.current();
    const t = setInterval(tick, ms);
    const vis = () => { if (document.visibilityState === "visible") { clearTimeout(back); back = setTimeout(tick, 800); } };
    document.addEventListener("visibilitychange", vis);
    return () => { alive = false; clearInterval(t); clearTimeout(back); document.removeEventListener("visibilitychange", vis); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export const Beta = ({ testid = "beta-badge" }) => (
  <span className="ml-2 align-middle inline-flex items-center px-1.5 h-5 rounded border border-amber-400/40 bg-amber-400/10 text-[10px] font-mono font-semibold uppercase tracking-wider text-amber-200" data-testid={testid}>Beta</span>
);

export const PageHead = ({ title, sub, children, small }) => (
  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
    <div>
      {small ? <h2 className="font-mono text-sm font-semibold text-slate-200">{title}</h2>
        : <h1 className="font-mono text-xl sm:text-2xl font-bold tracking-tight text-slate-100" data-testid="page-title">{title}</h1>}
      {sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}
    </div>
    <div className="flex flex-wrap gap-2">{children}</div>
  </div>
);

/* ordered bouquet choice: the order is the channel order in apps when "bouquet order" is on */
// a logo / poster: an address as it is, a file of the logo folders (path, name or XC VM "s:1:/images/x.png") from the panel
export const imgSrc = (v) => !v ? "" : /^s:\d+:/.test(v) || !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(v) ? `/images/?p=${encodeURIComponent(v)}` : v;

export function BouquetOrder({ options = [], value = [], onChange, testid = "bouquet-order" }) {
  const name = (id) => options.find((o) => o.id === id)?.name || `#${id}`;
  const sel = (value || []).filter((id) => options.some((o) => o.id === id));
  const move = (i, d) => { const n = [...sel]; [n[i], n[i + d]] = [n[i + d], n[i]]; onChange(n); };
  const rest = options.filter((o) => !sel.includes(o.id));
  return (
    <div className="rounded-md bg-side border border-white/15 p-2 space-y-2" data-testid={testid}>
      {options.length > 1 && (
        <div className="flex items-center gap-2 text-[11px]">
          <span className="flex-1 text-slate-500" data-testid={`${testid}-count`}>{sel.length} de {options.length} selecionados</span>
          <button type="button" disabled={rest.length === 0} onClick={() => onChange([...sel, ...rest.map((o) => o.id)])} data-testid={`${testid}-all`}
            className="px-2 py-0.5 rounded border border-white/10 text-slate-300 hover:text-white hover:border-white/25 transition-colors disabled:opacity-30">Selecionar todos</button>
          <button type="button" disabled={sel.length === 0} onClick={() => onChange([])} data-testid={`${testid}-none`}
            className="px-2 py-0.5 rounded border border-white/10 text-slate-300 hover:text-white hover:border-white/25 transition-colors disabled:opacity-30">Desmarcar todos</button>
        </div>
      )}
      {sel.length === 0 && <p className="text-[11px] text-slate-500">Nenhum bouquet selecionado</p>}
      {sel.map((id, i) => (
        <div key={id} className="flex items-center gap-1 rounded bg-orange-600/10 border border-orange-500/30 px-2 h-7 text-[11px] text-orange-100" data-testid={`${testid}-sel-${id}`}>
          <span className="font-mono text-slate-500 w-5">{i + 1}</span><span className="flex-1 truncate">{name(id)}</span>
          <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="p-0.5 disabled:opacity-30" data-testid={`${testid}-up-${id}`}><ChevronUp className="w-3.5 h-3.5" /></button>
          <button type="button" disabled={i === sel.length - 1} onClick={() => move(i, 1)} className="p-0.5 disabled:opacity-30" data-testid={`${testid}-down-${id}`}><ChevronDown className="w-3.5 h-3.5" /></button>
          <button type="button" onClick={() => onChange(sel.filter((x) => x !== id))} className="p-0.5 hover:text-rose-300" data-testid={`${testid}-remove-${id}`}><X className="w-3.5 h-3.5" /></button>
        </div>
      ))}
      {rest.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-white/5">
          {rest.map((o) => (
            <button type="button" key={o.id} onClick={() => onChange([...sel, o.id])} data-testid={`${testid}-add-${o.id}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border border-white/10 text-slate-400 hover:text-slate-200"><Plus className="w-3 h-3" />{o.name}</button>
          ))}
        </div>
      )}
    </div>
  );
}
