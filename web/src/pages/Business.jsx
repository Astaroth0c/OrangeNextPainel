import { useState } from "react";
import { ResellerApiKey } from "./ApiKeys";
import { Coins, Link2, CalendarPlus, KeyRound, Layers, Lock, StickyNote } from "lucide-react";
import { api, fmt, lineStatus } from "../api";
import { useAuth } from "../App";
import ResourcePage, { useLookups } from "../Resource";
import { BouquetOrder, Button, CopyBtn, Field, Go, IconBtn, Input, Modal, Select, Status, Textarea, useCopy, useToast } from "../ui";
import { RefundBtn } from "./Support";
import { ExtendModal } from "../ExtendLine";
import { PlaylistModal, ResellerDomain, playlistOptions } from "./Domains";
import { CountrySelect, countryName } from "../countries";

export const FORMATS = [{ value: "ts", label: "MPEG-TS" }, { value: "m3u8", label: "HLS" }];
// Resellers > Their own domain: "tv.example.com" or a full address
export const dnsBase = (d) => { const x = d.trim().replace(/\/+$/, ""); return /:\/\//.test(x) ? x : `http://${x}`; };
export const m3uFor = (base, l) => `${base}/get.php?username=${encodeURIComponent(l.username)}&password=${encodeURIComponent(l.password)}&type=m3u_plus&output=ts`;
export const m3uUrl = (base, l) => m3uFor(l.owner_dns ? dnsBase(l.owner_dns) : base, l);
export const LINE_STATUS = [["active", "Ativo"], ["disabled", "Desativado"], ["expired", "Expirado"], ["trial", "Trial"], ["ministra", "Ministra (MAG)"], ["expiring", "Expiring soon"]].map(([value, label]) => ({ value, label }));
// Lock to internet provider: the provider kept from the first connection, with a reset. "Internet provider" shows the
// provider detected from the line's connections (recorded on every connection, like XC VM), visible when editing.
export const ispFields = [
  { key: "_isp_info", label: "Provedor de internet", type: "custom", render: (v) => (
    <div className="text-sm" data-testid="line-last-isp">
      <span className={v.last_isp || v.last_asn ? "text-slate-200" : "text-slate-500"}>
        {v.last_isp || (v.last_asn ? "Network" : "Not detected yet")}{v.last_asn ? <span className="text-slate-500"> · AS{v.last_asn}</span> : null}
      </span>
      <span className="block text-[10px] text-slate-500">Detectado nas conexões desta linha</span>
    </div>) },
  { key: "isp_lock", label: "Travar ao provedor", type: "toggle", toggleLabel: "Só permitir o provedor da primeira conexão" },
  { key: "isp_asn", label: "Travada a", type: "custom", show: (v) => v.isp_lock, render: (v, set) => (
    <div className="flex items-center gap-3 text-sm" data-testid="line-isp-locked">
      <span className={v.isp_asn ? "text-slate-200" : "text-slate-500"}>{v.isp_asn ? `${v.isp_name || "Network"} (AS${v.isp_asn})` : "Recorded at the next connection"}</span>
      {v.isp_asn && <Button variant="ghost" onClick={() => { set("isp_asn", null); set("isp_name", ""); }} data-testid="line-isp-reset-btn">Redefinir</Button>}
    </div>) },
];
// Forced country (XC VM): viewers from another country are refused; the line no longer follows the allowed countries
export const countryField = { key: "forced_country", label: "País forçado", type: "custom",
  hint: "Espectadores de outro país são recusados. Desligado = a linha segue Configurações > Segurança > Países permitidos. Com \"Override country with first connection\" (Settings > Security), a line with 1 connection gets the country of its first connection: choose Off to reset it.",
  render: (v, set) => <CountrySelect value={v.forced_country} onChange={(x) => set("forced_country", x)} testid="field-forced_country" /> };
export const ipField = { key: "lock_ip", label: "IPs permitidos", placeholder: "Opcional", hint: "Um ou mais IPs ou intervalos (CIDR), separados por vírgula. Vazio = qualquer IP." };

const bqField = { key: "bouquet_ids", label: "Bouquets (na ordem)", type: "custom", render: (v, set, l) => <BouquetOrder options={l?.bouquets || []} value={v.bouquet_ids} onChange={(x) => set("bouquet_ids", x)} testid="field-bouquet_ids" /> };

// Manage Lines > IP / provedor: the newest connection now (country), or the line's last IP and provider in grey
function LineGeo({ r }) {
  const l = r.live;
  const ip = l?.ip || r.last_ip;
  const isp = l ? l.isp : r.last_isp;
  if (!ip) return <span className="text-slate-600" data-testid={`line-geo-${r.id}`}>—</span>;
  return (
    <div className="leading-tight" title={l ? "Watching now" : "Last connection"} data-testid={`line-geo-${r.id}`}>
      <div className="flex items-center gap-1.5">
        <span className={l ? "font-mono text-[11px] text-slate-200" : "font-mono text-[11px] text-slate-500"} data-testid={`line-geo-ip-${r.id}`}>{ip}</span>
        {l?.cc && <span className="px-1 py-px rounded border border-white/10 bg-white/5 font-mono text-[10px] text-slate-300" title={countryName(l.cc)} data-testid={`line-geo-cc-${r.id}`}>{l.cc}</span>}
      </div>
      {isp && <div className="text-[10px] text-slate-500 truncate max-w-[170px]" data-testid={`line-geo-isp-${r.id}`}>{isp}</div>}
    </div>
  );
}

// like XC VM: the line's notes right in the list (first line; the whole note on hover), no box to open
const noteText = (r) => [r.notes?.trim(), r.admin_notes?.trim() && `Admin: ${r.admin_notes.trim()}`].filter(Boolean).join("\n");
function LineNotes({ r }) {
  const n = r.notes?.trim(), a = r.admin_notes?.trim();
  if (!n && !a) return null;
  return (
    <div className="max-w-[260px] mt-0.5 text-[11px] leading-snug" data-testid={`line-notes-${r.id}`}>
      {n && <div className="text-amber-300/90 truncate" title={n} data-testid={`line-note-text-${r.id}`}>{n.split("\n")[0]}</div>}
      {a && <div className="text-slate-400 truncate" title={a} data-testid={`line-admin-note-text-${r.id}`}><span className="text-slate-500">Admin: </span>{a.split("\n")[0]}</div>}
    </div>
  );
}

// online now (green, at least one connection) or offline (red), like XC VM
function OnlineDot({ r }) {
  const n = r.active_cons ?? 0;
  return (
    <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${n > 0 ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]" : "bg-rose-500/90"}`}
      title={n > 0 ? `Online: ${n} connection${n > 1 ? "s" : ""} now` : "Offline"} data-online={n > 0 ? "1" : "0"} data-testid={`line-online-${r.id}`} />
  );
}

export const lineCols = (showOwner, ownerLink = (r) => (r.owner_id ? `/resellers?open=${r.owner_id}` : null), geo = true) => [
  { key: "username", label: "Usuário", sort: true, render: (r) => (
    <div className="min-w-0">
      <span className="inline-flex items-center gap-1.5"><OnlineDot r={r} /><span className="font-mono text-orange-300">{r.username}</span><CopyBtn text={r.username} what="Username" testid={`copy-user-${r.id}`} /></span>
      <LineNotes r={r} />
    </div>) },
  { key: "password", label: "Senha", render: (r) => <span className="inline-flex items-center gap-1"><span className="font-mono text-slate-400">{r.password}</span><CopyBtn text={r.password} what="Password" testid={`copy-pass-${r.id}`} /></span> },
  { key: "status", label: "Situação", render: (r) => (
    <span className="inline-flex items-center gap-1.5"><Status value={lineStatus(r)} testid={`line-status-${r.id}`} />
      {r.is_restreamer && <span className="px-1.5 py-0.5 rounded border border-cyan-500/30 bg-cyan-500/10 text-[10px] font-medium text-cyan-300" title="Linha de restreamer" data-testid={`line-restreamer-${r.id}`}>Restreamer</span>}
      {r.forced_country && <span className="px-1.5 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-[10px] font-mono font-medium text-amber-300" title={`Forced country: ${countryName(r.forced_country)}`} data-testid={`line-country-${r.id}`}>{r.forced_country}</span>}
      {r.admin_locked && !r.enabled && <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-[10px] font-medium text-rose-300" title="Desativada por um administrador: só um administrador pode reativar" data-testid={`line-admin-lock-${r.id}`}><Lock size={10} />Bloqueio de admin</span>}</span>) },
  ...(showOwner ? [{ key: "owner_name", label: "Proprietário", render: (r) => <Go to={ownerLink(r)} testid={`line-owner-${r.id}`} className="text-slate-400">{r.owner_name || "Admin"}</Go> }] : []),
  { key: "package_name", label: "Pacote", render: (r) => <Go to={showOwner === true && r.package_id ? `/packages?open=${r.package_id}` : null} testid={`line-package-${r.id}`} className="text-slate-400">{r.package_name || "—"}</Go> },
  { key: "expires_at", label: "Expira em", sort: true, render: (r) => <span className="font-mono" data-testid={`line-expires-${r.id}`}>{r.expires_at ? fmt.expiry(r.expires_at) : "Nunca"}</span> },
  { key: "conns", label: "Conex.", render: (r) => <span className="font-mono"><span className={r.active_cons ? "text-emerald-300" : "text-slate-500"}>{r.active_cons ?? 0}</span><span className="text-slate-600">/{r.max_connections}</span></span> },
  ...(geo ? [{ key: "live", label: "IP / provedor", render: (r) => <LineGeo r={r} /> }] : []),
  { key: "last_seen", label: "Visto por último", render: (r) => <span className="font-mono text-slate-500">{fmt.dateTime(r.last_seen)}</span> },
];

export function Lines() {
  const { info } = useAuth();
  const [lk] = useLookups();
  const copy = useCopy();
  const toast = useToast();
  const [ext, setExt] = useState(null);
  const [links, setLinks] = useState(null);
  return (
    <>
    <ResourcePage testid="lines-page" title="Linhas" sub="Contas de assinatura usadas no TiviMate, IPTV Smarters e outros apps Xtream" endpoint="/admin/lines"
      lookups={lk} createLabel="Adicionar linha" modalWide bulk={["enable", "disable", "extend", "delete"]}
      defaults={{ enabled: true, is_trial: false, is_restreamer: false, max_connections: 1, allowed_formats: ["ts", "m3u8"], bouquet_ids: [], forced_country: "" }}
      toBody={(f) => { const b = { ...f }; ["owner_name", "owner_dns", "package_name", "active_cons", "last_seen", "last_ip", "last_isp", "last_asn", "_isp_info", "_orig"].forEach((k) => delete b[k]); return b; }}
      filters={[{ key: "status", label: "Qualquer situação", options: LINE_STATUS }, { key: "owner_id", label: "Todos os proprietários", options: (l) => [{ value: "none", label: "Admin" }, ...(l.resellers || []).map((r) => ({ value: r.id, label: r.name }))] },
        { key: "package_id", label: "Todos os pacotes", options: (l) => (l.packages || []).map((p) => ({ value: p.id, label: p.name })) }]}
      fields={[
        { key: "enabled", label: "Ativado", type: "toggle", toggleLabel: "A linha pode conectar", full: true },
        { key: "username", label: "Usuário", placeholder: "Deixe vazio para gerar" },
        { key: "password", label: "Senha", placeholder: "Deixe vazio para gerar" },
        { key: "owner_id", label: "Revendedor", type: "select", optionsFrom: (l) => (l.resellers || []).map((r) => ({ value: r.id, label: r.name })), placeholder: "Admin (sem revendedor)" },
        { key: "package_id", label: "Pacote", type: "custom", full: false, hint: "Define conexões e validade (linha nova: a partir de hoje, pacote alterado: soma ao tempo restante). Você ainda pode mudá-los.",
          render: (v, set, l) => <PackagePick value={v} set={set} packages={l?.packages || []} /> },
        { key: "expires_at", label: "Expira em", type: "datetime", quick: true, clearLabel: "Nunca expira", placeholder: "Nunca expira", hint: "Escolha o dia no calendário, ou some meses num clique. Vazio = nunca expira" },
        { key: "max_connections", label: "Conexões máximas", type: "number" },
        bqField,
        { key: "allowed_formats", label: "Formatos ao vivo permitidos", type: "multiselect", options: FORMATS },
        ipField,
        { key: "lock_ua", label: "Travar ao user agent", placeholder: "Opcional" },
        ...ispFields,
        countryField,
        { key: "force_server_id", label: "Servidor", type: "select", placeholder: "Automático (menos carregado)", optionsFrom: (l) => (l.servers || []).map((s) => ({ value: s.id, label: s.name })),
          hint: "Canais ao vivo sempre tocam deste servidor quando ele os tem e está online" },
        { key: "force_proxy", label: "Anti-bloqueio", type: "toggle", toggleLabel: "Forçar proxy", hint: "Para um cliente bloqueado pela operadora: esta linha sempre passa por um proxy online do seu servidor (direto ao servidor quando não há nenhum online)" },
        { key: "is_trial", label: "Teste", type: "toggle", toggleLabel: "Linha de teste" },
        { key: "is_restreamer", label: "Restreamer", type: "toggle", toggleLabel: "Linha de restreamer", hint: "Segue as regras de Configurações > Restreamers (vários IPs, sem anti-flood, sem desconexão automática...)" },
        { key: "contact", label: "Contato do cliente", placeholder: "Telefone, e-mail ou Telegram" },
        { key: "notes", label: "Observações", type: "textarea", hint: "O revendedor da linha vê e edita estas observações" },
        { key: "admin_notes", label: "Observações do admin", type: "textarea", hint: "Privado: os revendedores nunca veem" },
      ]}
      columns={lineCols(true)}
      rowActions={(r, ctx) => (
        <>
          <NoteBtn line={r} base="/admin" admin onDone={ctx.reload} />
          <IconBtn icon={Link2} title="Playlist (link M3U)" data-testid={`copy-m3u-${r.id}`} onClick={() => {
            const opts = playlistOptions(lk.domains, info.public_url, r.owner_dns && dnsBase(r.owner_dns));
            if (!opts.length) return;
            if (opts.length > 1 || opts[0].https) setLinks({ line: r, opts }); else copy(m3uFor(opts[0].http, r), "M3U link");
          }} />
          <IconBtn icon={CalendarPlus} title="Renovar com um pacote" tone="success" data-testid={`extend-line-${r.id}`} onClick={() => setExt({ line: r, reload: ctx.reload })} />
          {r.owner_id && !r.is_trial && <RefundBtn line={r} base="/admin" onDone={ctx.reload} />}
        </>
      )}
    />
    <ExtendModal line={ext?.line} base="/admin" packages={lk.packages} toast={toast} onClose={() => setExt(null)} onDone={() => { ext.reload(); setExt(null); }} />
    <PlaylistModal title={links ? `Playlist of ${links.line.username}` : ""} opts={links?.opts} urlFor={(b) => (links ? m3uFor(b, links.line) : "")} onClose={() => setLinks(null)} />
    </>
  );
}

// like XC VM: the line's note from the list (in colour when there is one), read and changed without opening the line.
// Admins also get the private admin note; resellers only the note of their line
export function NoteBtn({ line, base, admin, onDone }) {
  const [open, setOpen] = useState(false);
  const has = !!(line.notes?.trim() || (admin && line.admin_notes?.trim()));
  return (
    <>
      <IconBtn icon={StickyNote} title={has ? noteText(admin ? line : { notes: line.notes }) : "No note yet"} data-testid={`line-note-btn-${line.id}`} data-has-note={has ? "1" : "0"} onClick={() => setOpen(true)}
        className={has ? "!text-amber-300 bg-amber-500/10 hover:bg-amber-500/20" : "opacity-40 hover:opacity-100"} />
      {open && <NoteModal line={line} base={base} admin={admin} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

function NoteModal({ line, base, admin, onClose, onDone }) {
  const toast = useToast();
  const [v, setV] = useState({ notes: line.notes || "", admin_notes: line.admin_notes || "" });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`${base}/lines/${line.id}`, { method: "PUT", body: admin ? v : { notes: v.notes } });
      toast("Note saved");
      onDone?.();
      onClose();
    } catch (e) { toast(e.message, "err"); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Note · ${line.username}`} testid="line-note-modal"
      footer={<><Button onClick={onClose} data-testid="line-note-cancel">Cancelar</Button><Button variant="primary" loading={busy} onClick={save} data-testid="line-note-save">Salvar</Button></>}>
      <div className="space-y-4">
        <Field label="Observação" hint={admin ? "The line's reseller sees and edits it" : undefined}>
          <Textarea rows={5} autoFocus value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} placeholder="Nome do cliente, telefone, qualquer anotação…" data-testid="line-note-input" />
        </Field>
        {admin && (
          <Field label="Observação do admin" hint="Privado: os revendedores nunca veem">
            <Textarea rows={4} value={v.admin_notes} onChange={(e) => setV({ ...v, admin_notes: e.target.value })} data-testid="line-admin-note-input" />
          </Field>
        )}
      </div>
    </Modal>
  );
}

// expiry given by a package: from now, or added to the time left of base (an existing line's expiry)
export const packageExpiry = (p, base) => {
  const from = Math.max(Date.now(), base ? new Date(base).getTime() : 0);
  return new Date(from + (p.is_trial ? p.trial_hours * 3600e3 : p.duration_days * 86400e3)).toISOString();
};

// choosing a package fills the connections and the expiry; going back to the line's own package restores its values
function PackagePick({ value, set, packages }) {
  const pick = (raw) => {
    const id = raw === "" ? null : Number(raw);
    const o = value._orig ?? { package_id: value.package_id ?? null, max_connections: value.max_connections, expires_at: value.expires_at ?? null, bouquet_ids: value.bouquet_ids ?? [], forced_country: value.forced_country || "", is_trial: !!value.is_trial };
    const p = packages.find((x) => x.id === id);
    set("_orig", o);
    set("package_id", id);
    if (!p) return;
    const back = value.id && id === o.package_id;
    set("max_connections", back ? o.max_connections : p.max_connections);
    // a package always implies an expiry: never restore/leave a line with a package but no expiry (unlimited access)
    set("expires_at", (back ? o.expires_at : packageExpiry(p, value.id ? o.expires_at : null)) || packageExpiry(p, null));
    // pre-check the package's default bouquets (admin can still add/remove); none set -> all of the package's bouquets
    set("bouquet_ids", back ? o.bouquet_ids : (p.default_bouquet_ids?.length ? p.default_bouquet_ids : (p.bouquet_ids || [])));
    // the package's forced country (XC VM)
    set("forced_country", back || !p.forced_country ? o.forced_country : p.forced_country);
    // a trial line given a paid package becomes a paid line (and a trial package makes it a trial)
    set("is_trial", back ? o.is_trial : !!p.is_trial);
  };
  return <Select data-testid="field-package_id" value={value.package_id ?? ""} placeholder="— Nenhum —" onChange={(e) => pick(e.target.value)}
    options={packages.map((p) => ({ value: p.id, label: `${p.name} · ${p.is_trial ? `${p.trial_hours} h` : `${p.duration_days} days`} · ${p.max_connections} conn.` }))} />;
}

// credits this reseller pays per package; empty = the package's normal price
function PackagePrices({ value, onChange, packages }) {
  const v = value || {};
  const paid = packages.filter((p) => !p.is_trial);
  const put = (id, x) => { const n = { ...v }; if (x === "") delete n[id]; else n[id] = Math.max(0, Number(x)); onChange(n); };
  if (!paid.length) return <p className="text-xs text-slate-500">Nenhum pacote pago ainda</p>;
  return (
    <div className="rounded-md border border-white/10 divide-y divide-white/5" data-testid="reseller-package-prices">
      {paid.map((p) => (
        <div key={p.id} className="flex items-center gap-3 px-3 py-2">
          <span className="flex-1 text-sm text-slate-300 truncate">{p.name}</span>
          <span className="text-[11px] text-slate-500 font-mono">normal {fmt.credits(p.credit_cost)}</span>
          <div className="w-28 shrink-0"><Input type="number" min="0" step="0.01" placeholder="Normal" value={v[p.id] ?? ""} onChange={(e) => put(p.id, e.target.value)} data-testid={`reseller-price-${p.id}`} /></div>
        </div>
      ))}
    </div>
  );
}

function CreditsModal({ r, onClose, onDone }) {
  const toast = useToast();
  const [amt, setAmt] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (sign) => {
    const n = Number(amt);
    if (!n || n <= 0) return toast("Enter a positive amount", "err");
    setBusy(true);
    try {
      const x = await api(`/admin/resellers/${r.id}/credits`, { method: "POST", body: { amount: sign * n, reason: reason || (sign > 0 ? "Credits added by admin" : "Credits removed by admin") } });
      toast(`New balance: ${fmt.credits(x.credits)} credits`);
      onDone();
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Modal open={!!r} onClose={onClose} title={`Credits · ${r?.username}`} testid="credits-modal"
      footer={<><Button variant="danger" loading={busy} onClick={() => go(-1)} data-testid="credits-remove-btn">Remover</Button><Button variant="success" loading={busy} onClick={() => go(1)} data-testid="credits-add-btn">Adicionar créditos</Button></>}>
      <div className="rounded-md bg-side border border-white/10 p-3 flex items-center justify-between">
        <span className="text-xs text-slate-400">Saldo atual</span>
        <span className="font-mono text-lg font-bold text-emerald-300" data-testid="credits-balance">{fmt.credits(r?.credits)}</span>
      </div>
      <Field label="Quantidade"><Input data-testid="credits-amount-input" type="number" min="0" step="0.5" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder="ex.: 10" /></Field>
      <Field label="Motivo"><Input data-testid="credits-reason-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex.: Pagamento recebido" /></Field>
    </Modal>
  );
}

export function Resellers() {
  const [lk] = useLookups();
  const [cr, setCr] = useState(null);
  const [rk, setRk] = useState(0);
  return (
    <>
      <ResourcePage testid="resellers-page" title="Revendedores" sub="Revendedores e seus sub-revendedores compram linhas com créditos; o grupo define o que podem fazer" endpoint="/admin/resellers" createLabel="Add reseller" reloadKey={rk}
        lookups={lk} defaults={{ enabled: true, group_id: 2, parent_id: null }}
        toBody={(f) => { const b = { ...f }; ["credits", "line_count", "active_lines", "last_login", "role", "group_name", "parent_name", "sub_count", "max_trials_per_day"].forEach((k) => delete b[k]); if (!b.password) delete b.password; return b; }}
        toForm={(r) => ({ ...r, password: "" })}
        filters={[{ key: "enabled", label: "Qualquer estado", options: [{ value: "true", label: "Ativado" }, { value: "false", label: "Desativado" }] },
          { key: "group_id", label: "Todos os grupos", options: (l) => (l.groups || []).filter((g) => !g.is_admin).map((g) => ({ value: g.id, label: g.name })) },
          { key: "parent_id", label: "Todos os proprietários", options: (l) => [{ value: "none", label: "Admin (nível máximo)" }, ...(l.resellers || []).map((r) => ({ value: r.id, label: r.name }))] }]}
        fields={[
          { key: "username", label: "Usuário", required: true },
          { key: "password", label: "Senha", hint: "Pelo menos 6 caracteres. Deixe vazio para manter a senha atual." },
          { key: "email", label: "E-mail" },
          { key: "group_id", label: "Grupo", type: "select", placeholder: "Escolha um grupo…", optionsFrom: (l) => (l.groups || []).filter((g) => !g.is_admin).map((g) => ({ value: g.id, label: g.name })) },
          { key: "parent_id", label: "Proprietário", type: "select", placeholder: "Nenhum (revendedor principal)", hint: "Torná-lo sub-revendedor de outro revendedor",
            optionsFrom: (l, v) => { const rs = l.resellers || []; const below = new Set(v.id ? [v.id] : []);
              for (let grew = true; grew;) { grew = false; rs.forEach((r) => { if (r.parent_id && below.has(r.parent_id) && !below.has(r.id)) { below.add(r.id); grew = true; } }); }
              return rs.filter((r) => !below.has(r.id)).map((r) => ({ value: r.id, label: r.name })); } },
          { key: "enabled", label: "Ativado", type: "toggle", toggleLabel: "Can sign in" },
          { key: "can_set_forced_country", label: "País forçado", type: "toggle", toggleLabel: "Pode definir o país forçado", hint: "Como no XC VM: este revendedor escolhe o país de uma linha quando o pacote dela não define um" },
          { key: "api_key_ui", label: "Chave de API (Teste / Linha)", type: "custom", full: true, render: (v) => <ResellerApiKey id={v.id} /> },
          { key: "dns", label: "Domínio próprio dele", type: "custom", render: (v, set, l) => <ResellerDomain value={v.dns} onChange={(x) => set("dns", x)} domains={l?.domains} />,
            hint: "Escrito nos links e apps das linhas dele (não dos sub-revendedores dele). Escolha um dos seus domínios ou digite um dele: apontado ao servidor, atrás de Cloudflare ou de um proxy reverso. Vazio = o domínio padrão do painel." },
          { key: "package_prices", label: "Preços de pacote dele", type: "custom", render: (v, set, l) => <PackagePrices value={v.package_prices} onChange={(x) => set("package_prices", x)} packages={l?.packages || []} /> },
          { key: "notes", label: "Observações", type: "textarea" },
        ]}
        columns={[
          { key: "username", label: "Usuário", sort: true, render: (r) => <span className="font-mono text-orange-300">{r.username}</span> },
          { key: "credits", label: "Créditos", sort: true, render: (r) => <span className="font-mono text-emerald-300" data-testid={`reseller-credits-${r.id}`}>{fmt.credits(r.credits)}</span> },
          { key: "lines", label: "Linhas", render: (r) => <Go to={`/lines?owner_id=${r.id}`} testid={`reseller-lines-${r.id}`} className="font-mono">{r.active_lines}<span className="text-slate-600">/{r.line_count}</span></Go> },
          { key: "group_name", label: "Grupo", render: (r) => <span data-testid={`reseller-group-${r.id}`}>{r.group_name || "—"}</span> },
          { key: "parent_name", label: "Proprietário", render: (r) => <Go to={r.parent_id ? `/resellers?open=${r.parent_id}` : null} testid={`reseller-owner-${r.id}`} className="text-slate-400">{r.parent_name || "—"}</Go> },
          { key: "sub_count", label: "Subs", render: (r) => <span className="font-mono text-slate-400">{r.sub_count}</span> },
          { key: "enabled", label: "Estado", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
          { key: "last_login", label: "Last login", render: (r) => <span className="font-mono text-slate-500">{fmt.dateTime(r.last_login)}</span> },
        ]}
        rowActions={(r) => <IconBtn icon={Coins} title="Gerenciar créditos" tone="success" data-testid={`reseller-credits-btn-${r.id}`} onClick={() => setCr(r)} />}
      />
      <CreditsModal r={cr} onClose={() => setCr(null)} onDone={() => { setCr(null); setRk((x) => x + 1); }} />
    </>
  );
}

export function Packages() {
  const [lk] = useLookups();
  return (
    <ResourcePage testid="packages-page" title="Pacotes" sub="O que os revendedores podem vender: duração, conexões, bouquets e preço em créditos" endpoint="/admin/packages" lookups={lk} createLabel="Adicionar pacote"
      defaults={{ enabled: true, is_trial: false, duration_days: 30, trial_hours: 24, max_connections: 1, credit_cost: 1, allowed_formats: ["ts", "m3u8"], bouquet_ids: [], default_bouquet_ids: [], forced_country: "" }}
      fields={[
        { key: "name", label: "Nome", required: true },
        { key: "is_trial", label: "Pacote de teste", type: "toggle", toggleLabel: "Teste grátis (sem créditos)" },
        { key: "duration_days", label: "Duração (dias)", type: "number", show: (v) => !v.is_trial },
        { key: "trial_hours", label: "Duração do teste (horas)", type: "number", show: (v) => v.is_trial },
        { key: "credit_cost", label: "Custo em créditos", type: "number", step: "0.01", show: (v) => !v.is_trial },
        { key: "max_connections", label: "Conexões máximas", type: "number" },
        bqField,
        { key: "default_bouquet_ids", label: "Já marcado por padrão nas linhas novas", type: "custom", full: true,
          hint: "Quando uma linha usa este pacote, estes bouquets já vêm marcados para você e seus revendedores; os outros bouquets do pacote continuam disponíveis. Vazio = todos.",
          render: (v, set, l) => <BouquetOrder options={(l?.bouquets || []).filter((b) => (v.bouquet_ids || []).includes(b.id))} value={(v.default_bouquet_ids || []).filter((id) => (v.bouquet_ids || []).includes(id))} onChange={(x) => set("default_bouquet_ids", x)} testid="field-default_bouquet_ids" /> },
        { key: "allowed_formats", label: "Formatos ao vivo permitidos", type: "multiselect", options: FORMATS },
        { key: "forced_country", label: "País forçado", type: "custom", render: (v, set) => <CountrySelect value={v.forced_country} onChange={(x) => set("forced_country", x)} testid="field-package-forced_country" />,
          hint: "Como no XC VM: as linhas criadas ou renovadas com este pacote recebem este país e os revendedores não podem mudá-lo. Desligado = a linha mantém a dela (revendedores autorizados escolhem)." },
        { key: "enabled", label: "Ativado", type: "toggle", toggleLabel: "Visible to resellers" },
      ]}
      columns={[
        { key: "name", label: "Nome", render: (r) => <span className="font-medium">{r.name}</span> },
        { key: "type", label: "Tipo", render: (r) => <Status value={r.is_trial ? "trial" : "active"} label={r.is_trial ? "Trial" : "Paid"} /> },
        { key: "duration", label: "Duração", render: (r) => <span className="font-mono">{r.is_trial ? `${r.trial_hours} h` : `${r.duration_days} days`}</span> },
        { key: "max_connections", label: "Conexões", render: (r) => <span className="font-mono">{r.max_connections}</span> },
        { key: "credit_cost", label: "Custo", render: (r) => <span className="font-mono text-emerald-300">{r.is_trial ? "Free" : fmt.credits(r.credit_cost)}</span> },
        { key: "bouquets", label: "Bouquets", render: (r) => <span className="font-mono text-slate-400">{(r.bouquet_ids || []).length}</span> },
        { key: "forced_country", label: "País", render: (r) => <span className="font-mono text-slate-400" title={countryName(r.forced_country)} data-testid={`package-country-${r.id}`}>{r.forced_country || "—"}</span> },
        { key: "enabled", label: "Estado", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
      ]}
    />
  );
}

const PX_TYPES = [{ value: "socks5", label: "SOCKS5" }, { value: "http", label: "HTTP" }];
const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
const pxParse = (url) => {
  try {
    const u = new URL(url);
    return { type: u.protocol.startsWith("socks") ? "socks5" : "http", host: u.hostname, port: u.port ? Number(u.port) : null, username: dec(u.username), password: dec(u.password) };
  } catch { return { type: "http", host: "", port: null, username: "", password: "" }; }
};
const pxUrl = ({ type, host, port, username, password }) => {
  const h = (host || "").trim();
  if (!h || !port) throw new Error("Host and port are required");
  const auth = username ? `${encodeURIComponent(username)}${password ? ":" + encodeURIComponent(password) : ""}@` : "";
  return `${type === "socks5" ? "socks5" : "http"}://${auth}${h}:${port}`;
};

const groupName = (l, id) => (l.proxy_groups || []).find((g) => g.id === id)?.name || `group ${id}`;

// proxy groups: a channel keeps its proxy; when it fails, the other proxies of its group take over (Settings > Streaming)
function ProxyGroups({ lookups, reloadKey, onChange }) {
  return (
    <ResourcePage testid="proxy-groups-page" compact title="Grupos de proxies" endpoint="/admin/proxy_groups" lookups={lookups} reloadKey={reloadKey} onLoad={onChange}
      sub="Um canal mantém o próprio proxy; se ele falha, os outros proxies do grupo assumem (Configurações > Streaming > Failover de proxy). Um proxy sem grupo não tem reserva."
      createLabel="Add group" defaults={{ proxy_ids: [] }} bulk={["delete"]}
      fields={[
        { key: "name", label: "Nome", required: true, placeholder: "RO / ES" },
        { key: "proxy_ids", label: "Proxies deste grupo", type: "multiselect", full: true, hint: "Um proxy fica em no máximo um grupo: marcá-lo aqui o tira do outro grupo.",
          optionsFrom: (l, v) => (l.proxies || []).map((p) => ({ value: p.id, label: p.group_id && p.group_id !== v.id ? `${p.name} (now in ${groupName(l, p.group_id)})` : p.name })) },
        { key: "notes", label: "Observações", type: "textarea" },
      ]}
      columns={[
        { key: "name", label: "Nome", render: (r) => <span className="inline-flex items-center gap-2 font-medium" data-testid={`proxy-group-name-${r.id}`}><Layers className="w-3.5 h-3.5 text-purple-300" />{r.name}</span> },
        { key: "proxies", label: "Proxies", render: (r) => <span className="text-[11px] text-slate-300" data-testid={`proxy-group-members-${r.id}`} title={(r.proxy_names || []).join(", ")}>
          <span className="font-mono text-slate-100">{(r.proxy_ids || []).length}</span>{(r.proxy_names || []).length ? ` · ${r.proxy_names.slice(0, 4).join(", ")}${r.proxy_names.length > 4 ? ", ..." : ""}` : " · empty"}</span> },
        { key: "enabled_count", label: "Ativado", render: (r) => <span className="font-mono text-slate-400" data-testid={`proxy-group-enabled-${r.id}`}>{r.enabled_count}/{(r.proxy_ids || []).length}</span> },
      ]}
    />
  );
}

// Proxies > Channel sources: the proxy groups, then the SOCKS5 / HTTP proxies (each one in a group or none)
export function ChannelSourceProxies({ openNew }) {
  const [lk, reloadLk] = useLookups();
  const [pxTick, setPxTick] = useState(0);
  const [grTick, setGrTick] = useState(0);
  return (
    <div className="space-y-6">
      <ProxyGroups lookups={lk} reloadKey={grTick} onChange={() => { reloadLk(); setPxTick((t) => t + 1); }} />
      <SourceProxies openNew={openNew} lookups={lk} reloadKey={pxTick} onSaved={() => setGrTick((t) => t + 1)} />
    </div>
  );
}

// SOCKS5 / HTTP proxies used to fetch channel sources (shown in the Proxies page)
export function SourceProxies({ openNew, lookups, reloadKey, onSaved }) {
  return (
    <ResourcePage testid="proxies-page" compact title="Proxies SOCKS5 / HTTP" sub="Usado pelos seus servidores para buscar as fontes dos canais. Escolha um em cada canal, filme ou episódio." endpoint="/admin/proxies"
      canCreate={false} openNew={openNew} createLabel="Add proxy" defaults={{ enabled: true, type: "socks5", group_id: null }} lookups={lookups} reloadKey={reloadKey} onSaved={onSaved}
      toForm={(r) => ({ ...r, ...pxParse(r.url) })}
      toBody={({ type, host, port, username, password, ...f }) => ({ ...f, url: pxUrl({ type, host, port, username, password }) })}
      fields={[
        { key: "name", label: "Nome", required: true, placeholder: "SOCKS Paris" },
        { key: "type", label: "Tipo", type: "select", options: PX_TYPES, noEmpty: true, stringValue: true },
        { key: "host", label: "Host", required: true, placeholder: "1.2.3.4 ou proxy.exemplo.com" },
        { key: "port", label: "Porta", type: "number", required: true, placeholder: "1080" },
        { key: "username", label: "Usuário", hint: "Deixe vazio se o proxy não tem login" },
        { key: "password", label: "Senha", type: "password" },
        { key: "group_id", label: "Grupo de proxies", type: "select", placeholder: "Sem grupo (sem reserva)", optionsFrom: (l) => (l.proxy_groups || []).map((g) => ({ value: g.id, label: g.name })),
          hint: "Se este proxy falha, os canais dele passam pelos outros proxies do grupo (Configurações > Streaming > Failover de proxy)." },
        { key: "enabled", label: "Ativado", type: "toggle" },
        { key: "notes", label: "Observações", type: "textarea" },
      ]}
      columns={[
        { key: "name", label: "Nome", render: (r) => <span className="inline-flex items-center gap-2 font-medium"><KeyRound className="w-3.5 h-3.5 text-purple-300" />{r.name}</span> },
        { key: "group", label: "Grupo", render: (r) => (r.group_name ? <span data-testid={`src-proxy-group-${r.id}`} className="text-[11px] px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-200">{r.group_name}</span>
          : <span data-testid={`src-proxy-group-${r.id}`} className="text-[11px] text-slate-500">Sem grupo</span>) },
        { key: "type", label: "Tipo", render: (r) => <span data-testid={`src-proxy-type-${r.id}`} className="font-mono text-[11px] px-1.5 py-0.5 rounded border border-white/10 text-slate-300">{pxParse(r.url).type.toUpperCase()}</span> },
        { key: "url", label: "Endereço", render: (r) => { const p = pxParse(r.url); return <span data-testid={`src-proxy-addr-${r.id}`} className="font-mono text-[11px] text-slate-400">{p.host}:{p.port}{p.username ? " · with login" : ""}</span>; } },
        { key: "enabled", label: "Estado", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
      ]}
    />
  );
}
