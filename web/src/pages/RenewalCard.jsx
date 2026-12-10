import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CalendarClock, Check, Eye, ImagePlus, Plus, QrCode, Save, ShieldCheck, Trash2, UserCircle, X } from "lucide-react";
import { api, auth, fmt } from "../api";
import { Beta, Button, Card, Field, IconBtn, Input, Modal, Select, Tabs, Textarea, Toggle, cx, useToast } from "../ui";

const STYLES = { night: "Night", alert: "Notice", light: "Light" };

// Renewal Card (beta): a reseller's own card for his clients whose subscription ends soon (or the admin's, for the lines
// without a reseller), drawn by the engine (renewal.go) and shown over their channel instead of the server's message (np_rcards)
const KINDS = [
  ["website", "Website", "example.com"], ["phone", "Phone", "+1 514 555 0100"], ["whatsapp", "WhatsApp", "+1 514 555 0100"],
  ["telegram", "Telegram", "@yourname"], ["facebook", "Facebook", "facebook.com/yourpage"], ["messenger", "Messenger", "yourpage"],
  ["instagram", "Instagram", "@yourname"], ["tiktok", "TikTok", "@yourname"], ["email", "E-mail", "support@example.com"], ["other", "Other", "Anything else"],
];
// the days left in the language chosen (the same words as the engine's)
const LANGS = [
  ["en", "English", "Your subscription ends in 3 days"], ["fr", "Français", "Votre abonnement se termine dans 3 jours"],
  ["es", "Español", "Su suscripción termina en 3 días"], ["pt", "Português", "Sua assinatura termina em 3 dias"],
  ["de", "Deutsch", "Ihr Abonnement endet in 3 Tagen"], ["off", "Do not show", ""],
];
const kindOf = (k) => KINDS.find((x) => x[0] === k) || KINDS[KINDS.length - 1];
const nameOf = (x) => x.label || (x.kind === "other" ? "Other" : kindOf(x.kind)[1]);
const pick = (r) => ({ has_logo: r.has_logo, updated_at: r.updated_at, pending: r.pending, rejected: r.rejected, reject_reason: r.reject_reason, approved: r.approved });
const form = (c) => ({ enabled: c.enabled, title: c.title, body: c.body, contacts: c.contacts, qr: c.qr, style: c.style, secs: Number(c.secs), days_lang: c.days_lang });
const png = async (url, opts) => {
  const r = await fetch(url, { ...opts, headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth.token } });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "The card could not be drawn");
  return URL.createObjectURL(await r.blob());
};

// the picture as the engine draws it, with the saved logo and 3 days left
function RenewalPreview({ base, value, logoVer }) {
  const [url, setUrl] = useState(null), [err, setErr] = useState("");
  const key = JSON.stringify(value);
  useEffect(() => {
    let gone = false;
    const t = setTimeout(async () => {
      try {
        const made = await png(`/api${base}/preview`, { method: "POST", body: key });
        if (!gone) { setUrl((old) => { if (old) URL.revokeObjectURL(old); return made; }); setErr(""); }
      } catch (e) { if (!gone) setErr(e.message); }
    }, 450);
    return () => { gone = true; clearTimeout(t); };
  }, [base, key, logoVer]);
  return (
    <div className="relative w-full aspect-video rounded-md border border-white/10 bg-black overflow-hidden" data-testid="renewal-preview">
      {url && <img src={url} alt="Renewal card preview" className={cx("w-full h-full object-contain transition-opacity", err && "opacity-40")} data-testid="renewal-preview-image" />}
      {err && <p className="absolute inset-x-0 bottom-0 p-2 text-[11px] text-rose-300 bg-black/75" data-testid="renewal-preview-error">{err}</p>}
    </div>
  );
}

function ContactRow({ c, i, qr, set, remove, setQr }) {
  const [, name, hint] = kindOf(c.kind);
  return (
    <div className="flex flex-wrap md:flex-nowrap items-center gap-2" data-testid={`renewal-contact-${i}`}>
      <div className="w-32 shrink-0"><Select value={c.kind} onChange={(e) => set({ kind: e.target.value })} options={KINDS.map(([v, l]) => ({ value: v, label: l }))} data-testid={`renewal-contact-kind-${i}`} /></div>
      <div className="w-36 shrink-0"><Input value={c.label} maxLength={24} onChange={(e) => set({ label: e.target.value })} placeholder={c.kind === "other" ? "Name (e.g. Discord)" : `Name: ${name.toUpperCase()}`} title="O nome exibido no cartão" data-testid={`renewal-contact-label-${i}`} /></div>
      <div className="flex-1 min-w-[10rem]"><Input value={c.value} maxLength={120} onChange={(e) => set({ value: e.target.value })} placeholder={hint} aria-label={name} data-testid={`renewal-contact-value-${i}`} /></div>
      <button type="button" onClick={setQr} title="Usar no código QR" data-testid={`renewal-contact-qr-${i}`}
        className={cx("inline-flex items-center gap-1 h-8 px-2 rounded-md border text-[11px] transition-colors", qr ? "border-orange-500/60 bg-orange-600/20 text-orange-100" : "border-white/10 text-slate-400 hover:text-slate-200")}>
        <QrCode className="w-3.5 h-3.5" />QR
      </button>
      <IconBtn icon={Trash2} title="Remover" tone="danger" onClick={remove} data-testid={`renewal-contact-remove-${i}`} />
    </div>
  );
}

function Contacts({ c, set }) {
  const list = c.contacts;
  const put = (i, p) => set({ contacts: list.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const remove = (i) => set({ contacts: list.filter((_, j) => j !== i), qr: c.qr === i ? -1 : c.qr > i ? c.qr - 1 : c.qr });
  return (
    <Field label="Contatos" hint="Até 8. O nome você escolhe (em qualquer idioma); vazio, aparece o nome do tipo. Toque QR no que seus clientes escaneiam com o celular (4 contatos leem melhor num QR code)" as="div">
      <div className="space-y-2" data-testid="renewal-contacts">
        {list.map((x, i) => <ContactRow key={i} c={x} i={i} qr={c.qr === i} set={(p) => put(i, p)} remove={() => remove(i)} setQr={() => set({ qr: c.qr === i ? -1 : i })} />)}
        {list.length < 8 && <Button icon={Plus} onClick={() => set({ contacts: [...list, { kind: list.length ? "phone" : "website", label: "", value: "" }] })} data-testid="renewal-contact-add-btn">Adicionar contato</Button>}
        <p className="text-[11px] text-slate-500" data-testid="renewal-qr-status">{c.qr >= 0 && list[c.qr] ? `QR code: ${nameOf(list[c.qr])}` : "No QR code"}</p>
      </div>
    </Field>
  );
}

function Logo({ base, has, onDone }) {
  const toast = useToast();
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const send = async (data) => {
    setBusy(true);
    try { onDone(await api(`${base}/logo`, { method: "PUT", body: { data } })); toast(data ? "Logo saved" : "Logo removed"); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  const pick = (f) => {
    if (!f) return;
    if (!["image/png", "image/jpeg"].includes(f.type) || f.size > 1048576) { toast("The logo must be a PNG or JPG picture of 1 MB at most", "err"); return; }
    const r = new FileReader();
    r.onload = () => send(String(r.result).split(",")[1]);
    r.readAsDataURL(f);
  };
  return (
    <Field label="Logo" hint="PNG ou JPG, no máximo 1 MB; exibido no canto superior esquerdo (um PNG transparente fica melhor)" as="div">
      <div className="flex items-center gap-2">
        <input ref={input} type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => { pick(e.target.files[0]); e.target.value = ""; }} data-testid="renewal-logo-input" />
        <Button icon={ImagePlus} loading={busy} onClick={() => input.current.click()} data-testid="renewal-logo-btn">{has ? "Change logo" : "Add logo"}</Button>
        {has && <Button variant="ghost" icon={Trash2} disabled={busy} onClick={() => send(null)} data-testid="renewal-logo-remove-btn">Remover</Button>}
      </div>
    </Field>
  );
}

const Note = ({ tone, testid, children }) => (
  <p className={cx("px-3 py-2 rounded-md border text-xs", { rose: "border-rose-500/30 bg-rose-500/10 text-rose-200", amber: "border-amber-500/30 bg-amber-500/10 text-amber-200", emerald: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200" }[tone])} data-testid={testid}>{children}</p>
);

// what the clients see while a change waits for the admin
function Approval({ c }) {
  if (!c.approval || !c.updated_at) return null;
  const meanwhile = c.approved ? "your clients see your last approved card" : "your clients get the server's message";
  if (c.pending) return <Note tone="amber" testid="renewal-pending">Waiting for the admin's approval. Meanwhile {meanwhile}.</Note>;
  if (c.rejected) return (
    <Note tone="rose" testid="renewal-rejected">
      The admin did not approve your last changes: {meanwhile}. Change your card and save it to ask again.
      {c.reject_reason && <span className="block mt-1.5 text-rose-100" data-testid="renewal-reject-reason">Reason: {c.reject_reason}</span>}
    </Note>
  );
  return c.approved ? <Note tone="emerald" testid="renewal-approved">Aprovado pelo admin: este é o cartão que seus clientes veem.</Note> : null;
}

function When({ c, mine }) {
  const off = !c.server_on || !c.server_days;
  return (
    <div className="space-y-2">
      {!c.feature_on && <Note tone="amber" testid="renewal-feature-off">Os cartões de renovação (beta) estão desligados: nenhum cartão é exibido, todo cliente vê a mensagem do servidor. <Link to="/cards?tab=renewal" className="underline underline-offset-2" data-testid="renewal-feature-off-link">Ative em Cartões &gt; Cartões de renovação</Link>.</Note>}
      {c.admin_off && <Note tone="rose" testid="renewal-admin-off">O admin desligou seu cartão: seus clientes veem a mensagem do servidor.</Note>}
      <Approval c={c} />
      {off ? <Note tone="amber" testid="renewal-server-off">A mensagem "assinatura expirando em breve" está desligada (Configurações &gt; Vídeos de status): nenhum cartão é exibido por enquanto.</Note>
        : <p className="text-xs text-slate-400" data-testid="renewal-when">Durante os últimos <b className="text-slate-200">{c.server_days} days</b> of a subscription, once a day, when {mine ? "a client without a reseller" : "your client"} opens a live channel (MPEG-TS or HLS): this card over the channel for {Number(c.secs) || 15} seconds, the sound goes on. Trials and restreamer lines never get it{mine ? "; the resellers' clients get their reseller's card, or the server's message" : "; your sub-resellers' clients get their own card, or the server's message"}.</p>}
    </div>
  );
}

function DaysLang({ c, set }) {
  const ex = (LANGS.find((x) => x[0] === c.days_lang) || LANGS[0])[2];
  return (
    <Field label="Dias restantes" hint={ex ? `On the card: ${ex}` : "The days left are not shown"}>
      <Select value={c.days_lang} onChange={(e) => set({ days_lang: e.target.value })} options={LANGS.map(([v, l]) => ({ value: v, label: l }))} className="w-full" data-testid="renewal-days-lang-select" />
    </Field>
  );
}

function CardForm({ base, c, set, setC }) {
  const [logoVer, setLogoVer] = useState(0);
  return (
    <div className="grid xl:grid-cols-2 gap-5 items-start">
      <Card className="p-4 space-y-4">
        <Field label="Título"><Input value={c.title} maxLength={80} onChange={(e) => set({ title: e.target.value })} className="w-full" data-testid="renewal-title-input" /></Field>
        <Field label="Mensagem"><Textarea rows={3} value={c.body} maxLength={300} onChange={(e) => set({ body: e.target.value })} className="w-full" data-testid="renewal-body-input" /></Field>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Estilo"><Select value={c.style} onChange={(e) => set({ style: e.target.value })} options={Object.entries(STYLES).map(([k, l]) => ({ value: k, label: l }))} className="w-full" data-testid="renewal-style-select" /></Field>
          <Field label="Na tela (segundos)" hint="5 a 60"><Input type="number" min={5} max={60} value={c.secs} onChange={(e) => set({ secs: e.target.value })} className="w-full" data-testid="renewal-secs-input" /></Field>
          <DaysLang c={c} set={set} />
        </div>
        <Logo base={base} has={c.has_logo} onDone={(r) => { setC((x) => ({ ...x, ...pick(r) })); setLogoVer((v) => v + 1); }} />
        <Contacts c={c} set={set} />
      </Card>
      <div className="space-y-2 xl:sticky xl:top-4">
        <RenewalPreview base={base} value={form(c)} logoVer={logoVer} />
        <p className="text-[11px] text-slate-500">Desenhado pelo servidor de streaming, aqui com 3 dias restantes. Só é salvo quando você pressiona Salvar cartão.</p>
      </div>
    </div>
  );
}
// the card editor: base /reseller/renewal_card (a reseller's) or /admin/cards/renewal/mine (the admin's own)
export function RenewalEditor({ base, mine, initial }) {
  const toast = useToast();
  const [c, setC] = useState(initial), [saving, setSaving] = useState(false);
  const set = (p) => setC((x) => ({ ...x, ...p }));
  const save = async () => {
    setSaving(true);
    try {
      const r = await api(base, { method: "PUT", body: form(c) });
      setC(r);
      toast(r.pending ? "Card saved: it waits for the admin's approval" : "Renewal card saved");
    } catch (e) { toast(e.message, "err"); }
    setSaving(false);
  };
  return (
    <div className="space-y-5" data-testid="renewal-editor">
      <Card className="p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <Toggle checked={c.enabled} onChange={(enabled) => set({ enabled })} testid="renewal-enabled-toggle"
            label={c.enabled ? "My card is on for my clients" : "My card is off: my clients get the server's message"} />
          <Button variant="primary" icon={Save} loading={saving} onClick={save} data-testid="renewal-save-btn">Salvar cartão</Button>
        </div>
        <When c={c} mine={mine} />
      </Card>
      <CardForm base={base} c={c} set={set} setC={setC} />
    </div>
  );
}

// My Account: the account, and the renewal card (?tab=renewal) of a reseller (/reseller/renewal_card) or the admin (/admin/cards/renewal/mine);
// the feature off: the tab greyed, a reseller gets a message (the admin can still prepare his own card)
export function AccountTabs({ base, mine, children }) {
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const [c, setC] = useState(null);
  useEffect(() => { api(base).then(setC).catch((e) => toast(e.message, "err")); }, [base, toast]);
  const tab = sp.get("tab") === "renewal" ? "renewal" : "account";
  const off = c && !c.feature_on;
  const label = <span className={cx("inline-flex items-center", off && "opacity-50")} title={off ? "Turned off by the admin" : undefined} data-testid="account-renewal-label">Cartão de Renovação<Beta testid="account-renewal-beta" />{off && <span className="ml-1.5 text-[10px] font-mono uppercase" data-testid="account-renewal-off">Desligado</span>}</span>;
  return (
    <>
      <Card className="p-2"><Tabs testid="account-tab" value={tab} onChange={(k) => setSp(k === "renewal" ? { tab: k } : {})}
        tabs={[["account", "Conta", UserCircle], ["renewal", label, CalendarClock]]} /></Card>
      {tab !== "renewal" ? children : !c ? null : off && !mine ? (
        <Card className="p-6 flex items-start gap-3" data-testid="renewal-turned-off">
          <CalendarClock className="w-5 h-5 text-slate-500 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-slate-200 font-medium">Os cartões de renovação estão desligados pelo admin</p>
            <p className="text-xs text-slate-400 mt-1">Este recurso está em beta. Enquanto estiver desligado, seus clientes com assinatura acabando veem a mensagem do servidor. Você poderá criar seu cartão assim que o admin ativar.</p>
          </div>
        </Card>
      ) : (
        <div className="space-y-3" data-testid="renewal-card-page">
          <p className="text-xs text-slate-400">{mine ? "Your own card for your clients without a reseller" : "Your own card for your clients"} whose subscription ends soon, shown over their channel instead of the server's message{mine ? "; shown as soon as you save it." : "."}</p>
          <RenewalEditor base={base} mine={mine} initial={c} />
        </div>
      )}
    </>
  );
}

// ---------- admin (Announcement Cards > Renewal cards) ----------

function Shot({ id, which, label }) {
  const [url, setUrl] = useState(null), [err, setErr] = useState("");
  useEffect(() => { png(`/api/admin/cards/renewal/${id}/image?which=${which}`).then(setUrl).catch((e) => setErr(e.message)); }, [id, which]);
  return (
    <div className="space-y-1.5 min-w-0" data-testid={`renewal-admin-shot-${which}-${id}`}>
      <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">{label}</div>
      {url ? <img src={url} alt={label} className="w-full rounded-md border border-white/10" data-testid={`renewal-admin-image-${which}-${id}`} />
        : <div className="aspect-video rounded-md border border-white/10 bg-black/40 grid place-items-center text-xs text-slate-500">{err || "Drawing..."}</div>}
    </div>
  );
}

function AdminPicture({ r }) {
  const [open, setOpen] = useState(false);
  const both = r.pending && r.approved;
  return (
    <>
      <Button variant="ghost" icon={Eye} onClick={() => setOpen(true)} data-testid={`renewal-admin-view-${r.id}`}>Picture</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Renewal card of ${r.reseller}`} wide testid={`renewal-admin-modal-${r.id}`}>
        {open && <div className={cx("grid gap-4", both && "md:grid-cols-2")}>
          {(r.pending || !r.approved) && <Shot id={r.id} which="draft" label={r.pending ? "Waiting for your approval" : "As written (not approved)"} />}
          {r.approved && <Shot id={r.id} which="approved" label={r.pending ? "Shown now (approved)" : "Shown to his clients"} />}
        </div>}
      </Modal>
    </>
  );
}

const STATES = { pending: ["Waiting for approval", "text-amber-200 border-amber-500/40 bg-amber-500/10"], rejected: ["Not approved", "text-rose-200 border-rose-500/40 bg-rose-500/10"],
  approved: ["Approved", "text-emerald-200 border-emerald-500/40 bg-emerald-500/10"], none: ["Never approved", "text-slate-300 border-white/10"] };
const stateOf = (r) => (r.pending ? "pending" : r.rejected ? "rejected" : r.approved ? "approved" : "none");

// Reject: with a reason the reseller sees until his next change (optional)
function RejectButton({ r, busy, onReject }) {
  const [open, setOpen] = useState(false), [why, setWhy] = useState("");
  return (
    <>
      <Button variant="ghost" icon={X} loading={busy} onClick={() => { setWhy(""); setOpen(true); }} data-testid={`renewal-admin-reject-${r.id}`}>Rejeitar</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Reject the changes of ${r.reseller}`} testid={`renewal-admin-reject-modal-${r.id}`}>
        <div className="space-y-3">
          <Field label="Motivo (opcional)" hint="O revendedor vê na página Cartão de Renovação até alterar o cartão. No máximo 300 caracteres">
            <Textarea rows={3} maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} className="w-full" placeholder="ex.: remova o telefone, ele não é seu" data-testid={`renewal-admin-reject-reason-${r.id}`} />
          </Field>
          <p className="text-[11px] text-slate-500">Os clientes dele mantêm o último cartão aprovado, ou a mensagem do servidor se nenhum foi aprovado ainda.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)} data-testid={`renewal-admin-reject-cancel-${r.id}`}>Cancelar</Button>
            <Button variant="danger" icon={X} onClick={() => { setOpen(false); onReject(why); }} data-testid={`renewal-admin-reject-confirm-${r.id}`}>Rejeitar alterações</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

function AdminRow({ r, reload }) {
  const toast = useToast();
  const [busy, setBusy] = useState("");
  const act = async (what, call, done) => {
    setBusy(what);
    try { await call(); toast(done); reload(); window.dispatchEvent(new Event("np-renewal")); } catch (e) { toast(e.message, "err"); }
    setBusy("");
  };
  const [label, tone] = STATES[stateOf(r)];
  return (
    <div className="flex flex-col lg:flex-row lg:items-center gap-3 px-4 py-3 border-t border-white/5" data-testid={`renewal-admin-row-${r.id}`}>
      <div className="lg:w-44 shrink-0">
        <div className="text-sm text-slate-200 font-medium truncate">{r.reseller}</div>
        <div className="text-[11px] text-slate-500 font-mono">{fmt.dateTime(r.updated_at)}</div>
      </div>
      <div className="flex-1 min-w-0 text-xs text-slate-400">
        <div className="truncate text-slate-300">{r.title || "(no title)"}</div>
        <div className="truncate">{r.contacts.length} contact{r.contacts.length === 1 ? "" : "s"}{r.contacts.length ? `: ${r.contacts.map((x) => x.value).join(" · ")}` : ""}{r.has_logo ? " · logo" : ""}</div>
        {r.rejected && r.reject_reason && <div className="truncate text-rose-300" title={r.reject_reason} data-testid={`renewal-admin-reason-${r.id}`}>Reason: {r.reject_reason}</div>}
      </div>
      <span className={cx("inline-flex items-center h-6 px-2 rounded border text-[11px] font-mono shrink-0", tone)} data-testid={`renewal-admin-approval-${r.id}`}>{label}</span>
      <span className={cx("text-[11px] font-mono shrink-0", r.enabled ? "text-emerald-300" : "text-slate-500")} data-testid={`renewal-admin-state-${r.id}`}>{r.enabled ? "On by the reseller" : "Off by the reseller"}</span>
      {r.pending && <div className="flex gap-1.5 shrink-0">
        <Button variant="primary" icon={Check} loading={busy === "a"} onClick={() => act("a", () => api(`/admin/cards/renewal/${r.id}/approve`, { method: "POST", body: {} }), `${r.reseller}: card approved`)} data-testid={`renewal-admin-approve-${r.id}`}>Aprovar</Button>
        <RejectButton r={r} busy={busy === "r"} onReject={(reason) => act("r", () => api(`/admin/cards/renewal/${r.id}/reject`, { method: "POST", body: { reason } }), `${r.reseller}: changes not approved`)} />
      </div>}
      <Toggle checked={!r.admin_off} onChange={(on) => act("o", () => api(`/admin/cards/renewal/${r.id}`, { method: "PUT", body: { admin_off: !on } }), on ? `${r.reseller}: card allowed` : `${r.reseller}: card turned off`)}
        label={r.admin_off ? "Turned off by you" : "Allowed"} testid={`renewal-admin-allow-${r.id}`} />
      <AdminPicture r={r} />
    </div>
  );
}

function ApprovalSwitch({ opts, onChange }) {
  const toast = useToast();
  const flip = async (approval) => {
    try { onChange(await api("/admin/cards/renewal/options", { method: "PUT", body: { approval } })); toast(approval ? "Each change now waits for your approval" : "Changes now show at once"); window.dispatchEvent(new Event("np-renewal")); } catch (e) { toast(e.message, "err"); }
  };
  return (
    <div className="px-4 py-3 border-t border-white/5 space-y-1.5" data-testid="renewal-approval">
      <Toggle checked={opts.approval} onChange={flip} label="Aprove cada alteração do cartão de um revendedor" testid="renewal-approval-toggle" />
      <p className="text-[11px] text-slate-500" data-testid="renewal-approval-hint">{opts.approval
        ? "A reseller's change waits for you; meanwhile his clients see his last approved card, or the server's message if none was approved yet."
        : "A reseller's change shows at once. Turning approval off shows the changes waiting now."}</p>
    </div>
  );
}

// the whole feature (beta), off by default: on every server at once
function FeatureSwitch({ opts, onChange }) {
  const toast = useToast();
  const flip = async (on) => {
    try { onChange(await api("/admin/cards/renewal/options", { method: "PUT", body: { on } })); toast(on ? "Renewal cards are on" : "Renewal cards are off: every client gets the server's message"); window.dispatchEvent(new Event("np-renewal")); } catch (e) { toast(e.message, "err"); }
  };
  return (
    <div className="px-4 py-3 border-t border-white/5 space-y-1.5" data-testid="renewal-feature">
      <Toggle checked={opts.on} onChange={flip} label={opts.on ? "Renewal cards are on" : "Renewal cards are off"} testid="renewal-feature-toggle" />
      <p className="text-[11px] text-slate-500" data-testid="renewal-feature-hint">{opts.on
        ? "The resellers make their card in My Account > Renewal Card, and their clients see it during the last days of their subscription."
        : "Beta, off by default: no card is shown (yours included), every client whose subscription ends soon gets the server's message, and the resellers see their Renewal Card tab greyed."}</p>
    </div>
  );
}

export function AdminRenewalCards({ onOptions }) {
  const [rows, setRows] = useState(null), [opts, setOpts] = useState(null);
  const put = (o) => { setOpts(o); onOptions?.(o); };
  const load = () => {
    api("/admin/cards/renewal").then(setRows).catch(() => setRows([]));
    api("/admin/cards/renewal/options").then(put).catch(() => {});
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-5">
      <Card data-testid="renewal-admin">
        <div className="px-4 py-3">
          <div className="flex items-center gap-2"><CalendarClock className="w-4 h-4 text-orange-300" /><h2 className="font-mono text-sm font-semibold">Cartões de renovação de revendedores</h2><Beta testid="renewal-admin-beta" /></div>
          <p className="text-[11px] text-slate-500 mt-0.5">O cartão próprio de cada revendedor para os clientes com assinatura acabando (Configurações &gt; Vídeos de status &gt; Assinatura expirando em breve), no lugar da mensagem do servidor. Desligue e os clientes dele veem a mensagem do servidor.</p>
        </div>
        {opts && <FeatureSwitch opts={opts} onChange={(o) => { put(o); load(); }} />}
        {opts?.on && <ApprovalSwitch opts={opts} onChange={(o) => { put(o); load(); }} />}
        {rows && rows.length === 0 && <p className="px-4 py-3 border-t border-white/5 text-xs text-slate-500" data-testid="renewal-admin-empty">Nenhum revendedor criou um cartão ainda.</p>}
        {(rows || []).map((r) => <AdminRow key={r.id} r={r} reload={load} />)}
      </Card>
      <p className="text-xs text-slate-400 flex items-center gap-1.5" data-testid="renewal-mine-link"><ShieldCheck className="w-3.5 h-3.5 text-orange-300" />Seu próprio cartão, para os clientes sem revendedor:
        <Link to="/account?tab=renewal" className="text-orange-300 hover:text-orange-200 underline underline-offset-2" data-testid="renewal-mine-open">My Account &gt; Renewal Card</Link></p>
    </div>
  );
}
