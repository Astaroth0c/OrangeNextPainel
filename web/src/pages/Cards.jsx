import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CalendarClock, Eye, Megaphone, RefreshCw, Search, Send, Users, X } from "lucide-react";
import { api, auth, fmt } from "../api";
import { useLookups } from "../Resource";
import { Beta, Button, Card, Confirm, Field, Input, Modal, PageHead, Select, Tabs, Textarea, Toggle, cx, useToast } from "../ui";
import { AdminRenewalCards } from "./RenewalCard";

// Announcement cards: the panel (Erlang) picks the viewers, the engines (Go) draw the text into a 1280x720 picture and show
// it to the chosen viewers of live channels (TS) in place of the channel's picture, then the channel again live; MAG boxes
// on a film or an episode get the text
export const STYLES = { night: "Night", alert: "Notice", light: "Light" };

// the picture as the engine draws it (a moment after the last key)
export function CardPreview({ value }) {
  const [url, setUrl] = useState(null), [err, setErr] = useState("");
  const { title, body, style } = value;
  useEffect(() => {
    let gone = false, made = null;
    const t = setTimeout(async () => {
      try {
        const r = await fetch("/api/admin/cards/render", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth.token }, body: JSON.stringify({ title, body, style }) });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "The card could not be drawn");
        made = URL.createObjectURL(await r.blob());
        if (!gone) { setUrl((old) => { if (old) URL.revokeObjectURL(old); return made; }); setErr(""); }
      } catch (e) { if (!gone) setErr(e.message); }
    }, 400);
    return () => { gone = true; clearTimeout(t); };
  }, [title, body, style]);
  return (
    <div className="relative w-full aspect-video rounded-md border border-white/10 bg-black overflow-hidden" data-testid="card-preview">
      {url && <img src={url} alt="Card preview" className="w-full h-full object-contain" data-testid="card-preview-image" />}
      {err && <p className="absolute inset-x-0 bottom-0 p-2 text-[11px] text-rose-300 bg-black/70" data-testid="card-preview-error">{err}</p>}
    </div>
  );
}

const Chip = ({ label, onRemove, testid }) => (
  <span className="inline-flex items-center gap-1 h-6 pl-2 pr-1 rounded bg-orange-600/15 border border-orange-500/30 text-[11px] text-orange-100" data-testid={testid}>
    {label}<button type="button" onClick={onRemove} className="p-0.5 hover:text-white" data-testid={`${testid}-remove`}><X className="w-3 h-3" /></button>
  </span>
);

// a searched list (lines on the server, channels in a loaded list) where each pick becomes a chip
function Picker({ placeholder, search, picked, onChange, testid }) {
  const [q, setQ] = useState(""), [found, setFound] = useState([]);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return undefined; }
    const t = setTimeout(() => Promise.resolve(search(q.trim())).then(setFound).catch(() => setFound([])), 250);
    return () => clearTimeout(t);
  }, [q, search]);
  const add = (o) => { if (!picked.some((p) => p.id === o.id)) onChange([...picked, o]); setQ(""); setFound([]); };
  return (
    <div className="space-y-2" data-testid={testid}>
      <div className="relative">
        <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} className="pl-8 w-full" data-testid={`${testid}-search`} />
        {found.length > 0 && (
          <div className="absolute z-20 mt-1 w-full max-h-56 overflow-auto rounded-md border border-white/10 bg-slate-900 shadow-xl">
            {found.slice(0, 12).map((o) => (
              <button type="button" key={o.id} onClick={() => add(o)} className="block w-full text-left px-3 py-1.5 text-xs text-slate-200 hover:bg-white/5" data-testid={`${testid}-option-${o.id}`}>
                {o.name}{o.sub && <span className="text-slate-500"> · {o.sub}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {picked.length > 0 && <div className="flex flex-wrap gap-1.5">{picked.map((p) => <Chip key={p.id} label={p.name} testid={`${testid}-chip-${p.id}`} onRemove={() => onChange(picked.filter((x) => x.id !== p.id))} />)}</div>}
    </div>
  );
}

// a pick from a short list (resellers, categories) added as a chip
function ListPick({ options, picked, onChange, placeholder, testid }) {
  return (
    <div className="space-y-2" data-testid={testid}>
      <Select value="" placeholder={placeholder} options={options.filter((o) => !picked.some((p) => p.id === o.value)).map((o) => ({ value: o.value, label: o.label }))}
        onChange={(e) => { const o = options.find((x) => String(x.value) === e.target.value); if (o) onChange([...picked, { id: o.value, name: o.label }]); }} className="w-full" data-testid={`${testid}-select`} />
      {picked.length > 0 && <div className="flex flex-wrap gap-1.5">{picked.map((p) => <Chip key={p.id} label={p.name} testid={`${testid}-chip-${p.id}`} onRemove={() => onChange(picked.filter((x) => x.id !== p.id))} />)}</div>}
    </div>
  );
}

const REASONS = {
  other_format: "watching in another format", timeshift: "watching a replay (timeshift)",
  restreamer: "on a restreamer line", excluded_app: "on an app left out", gone: "left before the card", not_h264: "on a channel not in H.264",
  no_video: "on a channel without video", no_keyframe: "on a channel not started yet", unknown_size: "on a channel of unknown picture size",
  encode_failed: "card picture failed", busy: "already on a card", unreachable: "on a server not reachable",
};

// why nobody got it, for the message after Send
export function nobody(r) {
  const sk = Object.entries(r.skipped || {});
  if (!r.viewers) return "Nobody chosen is watching right now";
  const why = sk.map(([k, n]) => `${n} ${REASONS[k] || k}`).join(", ");
  const hint = r.skipped?.restreamer ? " (Exclusions: restreamer lines are left out)" : r.skipped?.excluded_app ? " (Exclusions: these apps are left out)" : "";
  return `Nobody could get the card: ${why}${hint}`;
}

export function Reach({ r, testid }) {
  if (!r) return null;
  const sk = Object.entries(r.skipped || {});
  const eng = r.engine || {};
  return (
    <div className="space-y-1.5 text-xs" data-testid={testid}>
      <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono">
        <span className="text-slate-300">Viewers: <b data-testid={`${testid}-viewers`}>{r.viewers}</b></span>
        <span className="text-orange-200">Card on live: <b data-testid={`${testid}-live`}>{r.live}</b></span>
        <span className="text-amber-200">MAG message: <b data-testid={`${testid}-mag`}>{r.mag}</b></span>
        {r.engine && <span className="text-emerald-300">Shown: <b data-testid={`${testid}-shown`}>{eng.shown || 0}</b> · back to live: <b data-testid={`${testid}-ended`}>{eng.ended || 0}</b></span>}
      </div>
      {r.restreamer_lines > 0 && <p className="text-amber-300/80" data-testid={`${testid}-restreamers`}>{r.restreamer_lines} restreamer line{r.restreamer_lines === 1 ? "" : "s"}: the customers watching through {r.restreamer_lines === 1 ? "it" : "them"} see the card too.</p>}
      {sk.length > 0 && <p className="text-slate-500" data-testid={`${testid}-skipped`}>Not possible: {sk.map(([k, n]) => `${n} ${REASONS[k] || k}`).join(", ")}</p>}
      {r.engine && Object.entries(eng).filter(([k]) => !["shown", "ended", "queued"].includes(k)).length > 0 &&
        <p className="text-slate-500">On the servers: {Object.entries(eng).filter(([k]) => !["shown", "ended", "queued"].includes(k)).map(([k, n]) => `${n} ${REASONS[k] || k}`).join(", ")}</p>}
    </div>
  );
}

function Compose({ card, set }) {
  return (
    <Card className="p-4 space-y-4">
      <div className="grid lg:grid-cols-2 gap-5">
        <div className="space-y-3">
          <Field label="Title"><Input value={card.title} maxLength={80} onChange={(e) => set({ title: e.target.value })} className="w-full" placeholder="e.g. Maintenance tonight" data-testid="card-title-input" /></Field>
          <Field label="Message"><Textarea rows={5} value={card.body} maxLength={400} onChange={(e) => set({ body: e.target.value })} className="w-full" placeholder="What the viewers read on their screen" data-testid="card-body-input" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Style"><Select value={card.style} onChange={(e) => set({ style: e.target.value })} options={Object.entries(STYLES).map(([k, l]) => ({ value: k, label: l }))} className="w-full" data-testid="card-style-select" /></Field>
            <Field label="On screen (seconds)" hint="5 to 60"><Input type="number" min={5} max={60} value={card.secs} onChange={(e) => set({ secs: e.target.value })} className="w-full" data-testid="card-secs-input" /></Field>
          </div>
        </div>
        <div className="space-y-2">
          <CardPreview value={card} />
          <p className="text-[11px] text-slate-500">Live channels: this picture instead of the channel's for the time chosen (the sound goes on), then the channel live. Films and series on a MAG box: the title and message as a box message.</p>
        </div>
      </div>
    </Card>
  );
}

function Audience({ t, set, lookups }) {
  const [chans, setChans] = useState(null);
  const needChans = t.live;
  useEffect(() => { if (needChans && !chans) api("/admin/content/live").then(setChans).catch(() => setChans([])); }, [needChans, chans]);
  const searchLines = useMemo(() => async (q) => ((await api("/admin/lines", { query: { q, limit: 12 } })).rows || []).map((l) => ({ id: l.id, name: l.username, sub: l.owner_name || "admin" })), []);
  const searchChans = useMemo(() => (q) => (chans || []).filter((c) => c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 12).map((c) => ({ id: c.id, name: c.name, sub: c.category })), [chans]);
  const kindOf = { live: "Live", movie: "Films", series: "Series" };
  const cats = (lookups.categories || []).filter((c) => t[c.kind]).map((c) => ({ value: c.id, label: `${kindOf[c.kind] || c.kind} · ${c.name}` }));
  return (
    <Card className="p-4 space-y-4">
      <div className="grid lg:grid-cols-2 gap-5">
        <div className="space-y-3">
          <Field label="Who" as="div">
            <Select value={t.who} onChange={(e) => set({ who: e.target.value })} className="w-full" data-testid="card-who-select"
              options={[{ value: "lines", label: "Chosen lines" }, { value: "resellers", label: "Clients of chosen resellers (and their sub-resellers)" }, { value: "all", label: "Everyone watching" }]} />
          </Field>
          {t.who === "lines" && <Picker placeholder="Search a line (username)" search={searchLines} picked={t.lines} onChange={(lines) => set({ lines })} testid="card-lines-picker" />}
          {t.who === "resellers" && <ListPick placeholder="Add a reseller" options={(lookups.resellers || []).map((r) => ({ value: r.id, label: r.name }))} picked={t.resellers} onChange={(resellers) => set({ resellers })} testid="card-resellers-picker" />}
        </div>
        <div className="space-y-3">
          <Field label="Watching" as="div">
            <div className="flex flex-wrap gap-4 pt-1">
              <Toggle checked={t.live} onChange={(live) => set({ live })} label="Live channels" testid="card-kind-live" />
              <Toggle checked={t.movie} onChange={(v) => set({ movie: v, series: v })} label="MAG boxes on films / series: message" testid="card-kind-vod-mag" />
            </div>
          </Field>
          {t.live && <Field label="Only these channels (none: all)" as="div"><Picker placeholder={chans ? "Search a channel" : "Loading channels…"} search={searchChans} picked={t.channels} onChange={(channels) => set({ channels })} testid="card-channels-picker" /></Field>}
          <Field label="Only these categories (none: all)" as="div"><ListPick placeholder="Add a category" options={cats} picked={t.categories} onChange={(categories) => set({ categories })} testid="card-categories-picker" /></Field>
        </div>
      </div>
    </Card>
  );
}

function Thumb({ id }) {
  const [url, setUrl] = useState(null), [open, setOpen] = useState(false);
  const load = async () => {
    if (!url) {
      const r = await fetch(`/api/admin/cards/${id}/image`, { headers: { Authorization: "Bearer " + auth.token } });
      if (r.ok) setUrl(URL.createObjectURL(await r.blob()));
    }
    setOpen(true);
  };
  return (
    <>
      <Button variant="ghost" icon={Eye} onClick={load} data-testid={`card-history-view-${id}`}>Picture</Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Card" wide testid={`card-history-modal-${id}`}>
        {url && <img src={url} alt="Announcement card" className="w-full rounded-md border border-white/10" data-testid={`card-history-image-${id}`} />}
      </Modal>
    </>
  );
}

function HistoryRow({ c }) {
  const [st, setSt] = useState(null), [busy, setBusy] = useState(false);
  const res = useMemo(() => { try { return JSON.parse(c.result || "{}"); } catch { return {}; } }, [c.result]);
  const refresh = async () => { setBusy(true); try { setSt(await api(`/admin/cards/${c.id}/status`)); } catch { /* shown as before */ } setBusy(false); };
  return (
    <div className="flex flex-col md:flex-row md:items-center gap-3 px-4 py-3 border-t border-white/5" data-testid={`card-history-row-${c.id}`}>
      <div className="md:w-56 shrink-0">
        <div className="text-sm text-slate-200 font-medium truncate">{c.title || c.body}</div>
        <div className="text-[11px] text-slate-500 font-mono">{fmt.dateTime(c.created_at)} · {c.secs}s</div>
      </div>
      <div className="flex-1 min-w-0"><Reach r={st || res} testid={`card-history-reach-${c.id}`} /></div>
      <div className="flex gap-1.5">
        <Button icon={RefreshCw} loading={busy} onClick={refresh} data-testid={`card-history-refresh-${c.id}`}>Status</Button>
        <Thumb id={c.id} />
      </div>
    </div>
  );
}

// kept for every card: apps (user agent) that never get one, restreamer lines left out or not
function Exclusions({ onSaved }) {
  const toast = useToast();
  const [o, setO] = useState(null), [txt, setTxt] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { api("/admin/cards/options").then((r) => { setO(r); setTxt((r.exclude_ua || []).join("\n")); }).catch(() => {}); }, []);
  if (!o) return null;
  const save = async () => {
    setBusy(true);
    try {
      const r = await api("/admin/cards/options", { method: "PUT", body: { exclude_ua: txt.split("\n").map((x) => x.trim()).filter(Boolean), skip_restreamers: o.skip_restreamers } });
      setO(r); setTxt(r.exclude_ua.join("\n")); toast("Exclusions saved"); onSaved();
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Card className="p-4 space-y-3" data-testid="card-exclusions">
      <div>
        <h2 className="font-mono text-sm font-semibold">Exclusions</h2>
        <p className="text-[11px] text-slate-500 mt-0.5">For "Everyone" and "Clients of resellers". Lines chosen by name always get the card on every connection.</p>
      </div>
      <div className="grid lg:grid-cols-2 gap-5">
        <Field label="Never for these apps (user agent)" hint="One per line, a part of the user agent is enough, any case (e.g. Kodi, Lavf, Enigma2)">
          <Textarea rows={4} value={txt} onChange={(e) => setTxt(e.target.value)} className="w-full" placeholder="Kodi" data-testid="card-exclude-ua-input" />
        </Field>
        <div className="space-y-3">
          <Toggle checked={o.skip_restreamers} onChange={(v) => setO({ ...o, skip_restreamers: v })} testid="card-skip-restreamers-toggle"
            label={o.skip_restreamers ? "Restreamer lines left out (their viewers are someone else's customers)" : "Restreamer lines get the card too"} />
          <div><Button variant="primary" loading={busy} onClick={save} data-testid="card-exclusions-save-btn">Save exclusions</Button></div>
        </div>
      </div>
    </Card>
  );
}

const EMPTY_T = { who: "lines", lines: [], resellers: [], live: true, movie: false, series: false, channels: [], categories: [] };

export default function Cards() {
  const toast = useToast();
  const [lookups] = useLookups();
  const [card, setCard] = useState({ title: "", body: "", style: "night", secs: 15 });
  const [t, setT] = useState(EMPTY_T);
  const [reach, setReach] = useState(null), [checking, setChecking] = useState(false);
  const [ask, setAsk] = useState(false), [sending, setSending] = useState(false);
  const [hist, setHist] = useState([]);
  const loadHist = () => api("/admin/cards").then(setHist).catch(() => {});
  useEffect(() => { loadHist(); }, []);
  useEffect(() => { setReach(null); }, [t]);
  const target = () => ({
    who: t.who, line_ids: t.lines.map((l) => l.id), reseller_ids: t.resellers.map((r) => r.id), live: t.live, movie: t.movie, series: t.series,
    channel_ids: t.live ? t.channels.map((c) => c.id) : [], category_ids: t.categories.map((c) => c.id),
  });
  const check = async () => {
    setChecking(true);
    try { setReach(await api("/admin/cards/preview", { method: "POST", body: target() })); } catch (e) { toast(e.message, "err"); }
    setChecking(false);
  };
  const send = async () => {
    setAsk(false); setSending(true);
    try {
      const r = await api("/admin/cards", { method: "POST", body: { ...target(), title: card.title, body: card.body, style: card.style, secs: Number(card.secs) } });
      setReach(r);
      toast(r.live + r.mag > 0 ? `Card sent: ${r.live} on live, ${r.mag} MAG message${r.mag === 1 ? "" : "s"}` : nobody(r), r.live + r.mag > 0 ? undefined : "err");
      loadHist();
    } catch (e) { toast(e.message, "err"); }
    setSending(false);
  };
  const ready = (card.title.trim() || card.body.trim()) && (t.live || t.movie || t.series);
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") === "renewal" ? "renewal" : "send";
  const [ro, setRo] = useState(null);
  useEffect(() => { api("/admin/cards/renewal/options").then(setRo).catch(() => {}); }, []);
  const pending = ro?.pending || 0;
  const head = <PageHead title={<>Announcement Cards<Beta testid="cards-beta" /></>} sub="A message on the screen of the viewers you choose, for a few seconds, then their channel again live" />;
  const tabs = <Card className="p-2"><Tabs testid="cards-tab" value={tab} onChange={(k) => setSp(k === "renewal" ? { tab: k } : {})}
    tabs={[["send", "Announcements", Megaphone], ["renewal", ro && !ro.on ? "Renewal cards (off)" : pending ? `Renewal cards (${pending} to approve)` : "Renewal cards", CalendarClock]]} /></Card>;
  if (tab === "renewal") {
    return (
      <div className="space-y-5" data-testid="cards-page">
        {head}
        {tabs}
        <AdminRenewalCards onOptions={setRo} />
      </div>
    );
  }
  return (
    <div className="space-y-5" data-testid="cards-page">
      {head}
      {tabs}
      <Compose card={card} set={(p) => setCard((c) => ({ ...c, ...p }))} />
      <Audience t={t} set={(p) => setT((x) => ({ ...x, ...p }))} lookups={lookups} />
      <Exclusions onSaved={() => setReach(null)} />
      <Card className="p-4 flex flex-col md:flex-row md:items-center gap-3">
        <div className="flex-1 min-w-0">{reach ? <Reach r={reach} testid="card-reach" /> : <p className="text-xs text-slate-500">Check who is watching now before sending: only current viewers get the card.</p>}</div>
        <div className="flex gap-2">
          <Button icon={Users} loading={checking} onClick={check} disabled={!(t.live || t.movie || t.series)} data-testid="card-check-btn">Who gets it now</Button>
          <Button variant="primary" icon={Send} loading={sending} onClick={() => setAsk(true)} disabled={!ready} data-testid="card-send-btn">Send card</Button>
        </div>
      </Card>
      <Confirm open={ask} title="Send this card now?" onCancel={() => setAsk(false)} onConfirm={send}
        message={`The viewers chosen see the card for ${Number(card.secs) || 15} seconds on live channels; MAG boxes on a film or a series get the message.`} />
      <Card data-testid="card-history">
        <div className="flex items-center gap-2 px-4 py-3"><Megaphone className="w-4 h-4 text-orange-300" /><h2 className="font-mono text-sm font-semibold">Sent cards</h2><span className="text-[11px] text-slate-500" data-testid="card-history-hint">the last 5; the pictures leave the servers once shown</span></div>
        {hist.length === 0 ? <p className={cx("px-4 pb-4 text-xs text-slate-500")} data-testid="card-history-empty">No card sent yet.</p> : hist.map((c) => <HistoryRow key={c.id} c={c} />)}
      </Card>
    </div>
  );
}
