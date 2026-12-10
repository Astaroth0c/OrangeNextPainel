import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { LifeBuoy, MessageSquareText, X } from "lucide-react";
import { api, fmt } from "./api";
import { cx, usePoll } from "./ui";

const POLL_MS = 15000;
const POP_MS = 12000;

// top bar ticket icon: unread badge, quick list, and a pop-up over the page for each new message
export function TicketBell({ admin }) {
  const base = admin ? "/admin/tickets" : "/reseller/tickets";
  const [d, setD] = useState({ count: 0, latest: [] });
  const [open, setOpen] = useState(false);
  const [pops, setPops] = useState([]);
  const seen = useRef(null);
  const nav = useNavigate();
  const load = useCallback(() => api(`${base}/unread`).then((x) => {
    const prev = seen.current;
    const fresh = prev ? x.latest.filter((t) => !prev[t.id] || prev[t.id] < t.updated_at) : [];
    seen.current = { ...(prev || {}), ...Object.fromEntries(x.latest.map((t) => [t.id, t.updated_at])) };
    if (fresh.length) setPops((p) => [...fresh.map((t) => ({ ...t, key: `${t.id}-${t.updated_at}` })), ...p.filter((o) => !fresh.some((t) => t.id === o.id))].slice(0, 3));
    setD(x);
  }).catch(() => {}), [base]);
  usePoll(load, POLL_MS, [load]);
  useEffect(() => { window.addEventListener("np:tickets", load); return () => window.removeEventListener("np:tickets", load); }, [load]);
  useEffect(() => {
    const t = document.title.replace(/^\(\d+\) /, "");
    document.title = d.count ? `(${d.count}) ${t}` : t;
  }, [d.count]);
  const go = (id) => { setOpen(false); setPops((p) => p.filter((o) => o.id !== id)); nav(id ? `/tickets?id=${id}` : "/tickets"); };
  return (
    <>
      <div className="relative">
        <button type="button" onClick={() => { setOpen(!open); setPops([]); }} title="Chamados" data-testid="topbar-tickets-btn"
          className={cx("relative p-2 rounded-md transition-colors", d.count ? "text-white bg-white/5" : "text-slate-400", "hover:text-white hover:bg-white/10")}>
          <LifeBuoy className="w-5 h-5" />
          {d.count > 0 && (
            <span className="absolute -top-1 -right-1 flex" data-testid="topbar-tickets-badge">
              <span className="absolute inset-0 rounded-full bg-rose-500 animate-ping opacity-60" />
              <span className="relative min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold leading-[18px] text-center ring-2 ring-base">{d.count > 99 ? "99+" : d.count}</span>
            </span>
          )}
        </button>
        {open && <Inbox d={d} go={go} close={() => setOpen(false)} />}
      </div>
      {createPortal(
        <div className="fixed top-16 right-3 sm:right-4 z-[60] w-[min(360px,calc(100vw-1.5rem))] space-y-2" data-testid="ticket-popups">
          {pops.map((t) => <Pop key={t.key} t={t} admin={admin} open={() => go(t.id)} close={() => setPops((p) => p.filter((o) => o.key !== t.key))} />)}
        </div>, document.body)}
    </>
  );
}

function Inbox({ d, go, close }) {
  return (
    <>
      {createPortal(<div className="fixed inset-0 z-30" onClick={close} data-testid="topbar-tickets-backdrop" />, document.body)}
      <div className="rise absolute right-0 top-12 z-50 w-[min(340px,calc(100vw-1.5rem))] rounded-xl bg-surface border border-white/15 shadow-2xl overflow-hidden" data-testid="topbar-tickets-panel">
        <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-200">Chamados</span>
          <span className={cx("text-[11px] font-mono", d.count ? "text-rose-300" : "text-slate-500")} data-testid="topbar-tickets-count">{d.count ? `${d.count} unread` : "all read"}</span>
        </div>
        {d.latest.length === 0 && <p className="px-4 py-6 text-center text-xs text-slate-500" data-testid="topbar-tickets-empty">Nenhuma mensagem nova</p>}
        {d.latest.map((t) => (
          <button type="button" key={t.id} onClick={() => go(t.id)} data-testid={`topbar-ticket-${t.id}`} className="w-full text-left px-4 py-3 border-b border-white/5 hover:bg-white/5 transition-colors">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0" />
              <span className="flex-1 truncate text-[13px] font-semibold text-slate-100">{t.subject}</span>
              <span className="shrink-0 text-[10px] font-mono text-slate-500">{fmt.dateTime(t.updated_at)}</span>
            </div>
            <p className="mt-1 pl-3.5 text-xs text-slate-400 line-clamp-2"><span className="text-slate-300">{t.author || t.reseller}:</span> {t.last_message}</p>
          </button>
        ))}
        <button type="button" onClick={() => go(null)} className="w-full h-10 text-xs font-semibold text-orange-300 hover:bg-white/5" data-testid="topbar-tickets-all-btn">Abrir todos os chamados</button>
      </div>
    </>
  );
}

function Pop({ t, admin, open, close }) {
  const done = useRef(close);
  done.current = close;
  useEffect(() => { const k = setTimeout(() => done.current(), POP_MS); return () => clearTimeout(k); }, []);
  return (
    <div className="rise rounded-xl bg-surface/95 backdrop-blur-md border border-orange-500/40 shadow-2xl shadow-black/50 overflow-hidden" data-testid={`ticket-popup-${t.id}`}>
      <div className="flex">
        <button type="button" onClick={open} className="flex-1 min-w-0 text-left p-3.5 flex gap-3 hover:bg-white/5 transition-colors" data-testid={`ticket-popup-open-${t.id}`}>
          <span className="w-9 h-9 shrink-0 rounded-full bg-orange-600/20 text-orange-300 flex items-center justify-center"><MessageSquareText className="w-4 h-4" /></span>
          <span className="min-w-0">
            <span className="block text-[11px] uppercase tracking-wider text-orange-300 font-semibold">New message{admin && t.reseller ? ` · ${t.reseller}` : ""}</span>
            <span className="block truncate text-[13px] font-semibold text-slate-100">{t.subject}</span>
            <span className="block text-xs text-slate-400 line-clamp-2">{t.last_message}</span>
          </span>
        </button>
        <button type="button" onClick={close} title="Dispensar" className="px-2.5 text-slate-500 hover:text-white" data-testid={`ticket-popup-close-${t.id}`}><X className="w-4 h-4" /></button>
      </div>
      <div className="h-0.5 bg-orange-500/60 origin-left" style={{ animation: `shrink ${POP_MS}ms linear forwards` }} />
    </div>
  );
}
