import { useEffect, useState } from "react";
import { Plus, RefreshCw, Trash2, Globe, ChevronUp, ChevronDown, Lock, ShieldCheck, Download, Star } from "lucide-react";
import { api, fmt } from "../api";
import { Button, CopyBtn, IconBtn, Input, Modal, cx, useToast } from "../ui";

// the indicative check of a domain: it is saved whatever the answer
const OK = "text-emerald-300 border-emerald-500/30 bg-emerald-500/10";
const WARN = "text-amber-300 border-amber-500/30 bg-amber-500/10";
const BUSY = "text-orange-300 border-orange-500/30 bg-orange-500/10";
const BAD = "text-rose-300 border-rose-500/30 bg-rose-500/10";
const CHECK = {
  direct: [OK, "Reaches this server"],
  cloudflare: [OK, "Through Cloudflare"],
  proxy: [OK, "Through a proxy"],
  port_closed: [WARN, "Port closed"],
  no_dns: [WARN, "No DNS record"],
  unreachable: [WARN, "Not reaching yet"],
};

const Chip = ({ tone, title, testid, children }) => (
  <span title={title} data-testid={testid} className={cx("inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap", tone)}>{children}</span>
);

export function CheckBadge({ status, detail, testid }) {
  if (!status) return <span className="text-[10px] text-slate-500" data-testid={testid}>Não verificado</span>;
  const [c, l] = CHECK[status] || CHECK.unreachable;
  return <span title={detail} data-testid={testid} data-status={status} className={cx("inline-flex px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap", c)}>{l}</span>;
}

export const DOMAIN_RE = /^(https?:\/\/)?(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}|\d{1,3}(\.\d{1,3}){3})(:\d{1,5})?$/;
export const hostOf = (a = "") => a.replace(/^https?:\/\//, "").split(/[:/]/)[0];
const isIp = (a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(hostOf(a));

const DAY = 86400000;
// certificates renew by themselves 30 days before they expire (main: panel + daily timer, load balancer: its engine)
export function renewInfo(exp) {
  if (!exp) return null;
  const left = (new Date(exp) - Date.now()) / DAY;
  if (left <= 0) return ["Expired: get a new certificate", "text-rose-300"];
  if (left <= 14) return [`Renewal late (${Math.ceil(left)} days left): port 80 must reach this server`, "text-rose-300"];
  if (left <= 30) return [`Renewing automatically (${Math.ceil(left)} days left)`, "text-amber-300"];
  return [`Renews automatically around ${fmt.date(new Date(new Date(exp).getTime() - 30 * DAY).toISOString())}`, "text-slate-500"];
}

const HELP = {
  main: "Every domain or IP your viewers use: pointed to this server, behind Cloudflare or behind a reverse proxy (no check needed, the badge is only a hint). The first one goes in playlists and apps; an app connected on another domain of the list keeps that domain. Tick \"Oferecido nas playlists\" on the domains you want to choose from when you give a line's playlist. Each domain can get its own free Let's Encrypt certificate (port 80 must reach this server). Write the full address (https://tv.example.com) when a proxy in front uses other ports than this server's.",
  lb: (s) => `Viewers of this load balancer are sent to the first one instead of its IP. Point it to ${s.ip}, or put Cloudflare or a reverse proxy in front that forwards to ${s.ip}:${s.http_port} and write the full address (https://lb1.example.com). HTTPS viewers get that https address, else the address of its SSL certificate.`,
};

// a domain's own certificate (main server): state, expiry and renewal, or the button to get one
function DomainSsl({ row, i, onCert, busy }) {
  const st = row.ssl_status || "";
  const t = `srv-domain-ssl-${i}`;
  if (row.ssl_main) return <Chip tone={OK} testid={t} title={row.ssl_expires ? `expires ${fmt.dateTime(row.ssl_expires)}` : ""}><ShieldCheck className="w-3 h-3" />Certificado do servidor</Chip>;
  if (st === "issuing") return <Chip tone={BUSY} testid={t}><RefreshCw className="w-3 h-3 animate-spin" />Solicitando certificado…</Chip>;
  if (st === "active") {
    const rn = renewInfo(row.ssl_expires);
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <Chip tone={OK} testid={t}><ShieldCheck className="w-3 h-3" />Certificate · until {fmt.date(row.ssl_expires)}</Chip>
        {rn && <span className={cx("text-[10px]", rn[1])} data-testid={`srv-domain-ssl-renew-${i}`}>{rn[0]}</span>}
      </span>
    );
  }
  if (isIp(row.address)) return <span className="text-[10px] text-slate-500" data-testid={t}>Sem certificado para um endereço IP</span>;
  const failed = st.startsWith("failed");
  return (
    <span className="inline-flex flex-wrap items-center gap-2 min-w-0">
      {failed && <Chip tone={BAD} testid={t} title={st}>Falha no certificado</Chip>}
      {failed && <span className="text-[10px] font-mono text-rose-300/80 truncate max-w-[260px]" title={st} data-testid={`srv-domain-ssl-error-${i}`}>{st.replace(/^failed: /, "")}</span>}
      <Button className="h-6 px-2 text-[11px]" icon={Lock} loading={busy === row.id} disabled={!!busy} onClick={() => onCert(row.id)} data-testid={`srv-domain-ssl-btn-${i}`}>{failed ? "Try again" : "Get certificate"}</Button>
    </span>
  );
}

function DomainItem({ d, i, n, row, main, busy, certBusy, onMove, onCheck, onRemove, onPlaylist, onCert }) {
  return (
    <div className="px-3 py-2 space-y-1.5" data-testid={`srv-domain-row-${i}`}>
      <div className="flex items-center gap-2">
        <span className="w-5 shrink-0 text-[10px] font-mono text-slate-500">{i + 1}</span>
        <div className="min-w-0 flex-1">
          <div className="font-mono text-xs text-slate-100 truncate" data-testid={`srv-domain-address-${i}`}>{d.address}{i === 0 && <span className="ml-2 text-[10px] font-sans text-orange-300" data-testid="srv-domain-first-label">{main ? "Playlists & apps" : "Viewers are sent here"}</span>}</div>
          <div className="font-mono text-[10px] text-slate-500 truncate" title={row?.check_detail}>{row ? row.base : "Checked after Save"}</div>
        </div>
        {row && <CheckBadge status={row.check_status} detail={row.check_detail} testid={`srv-domain-check-${i}`} />}
        <IconBtn icon={ChevronUp} title="Mover para cima" disabled={i === 0} onClick={() => onMove(i, -1)} data-testid={`srv-domain-up-${i}`} />
        <IconBtn icon={ChevronDown} title="Mover para baixo" disabled={i === n - 1} onClick={() => onMove(i, 1)} data-testid={`srv-domain-down-${i}`} />
        {row && <IconBtn icon={RefreshCw} title="Verificar de novo" disabled={!!busy} className={busy === row.id ? "animate-spin" : ""} onClick={() => onCheck(row.id)} data-testid={`srv-domain-recheck-${i}`} />}
        <IconBtn icon={Trash2} title="Remover" tone="danger" onClick={() => onRemove(i)} data-testid={`srv-domain-remove-${i}`} />
      </div>
      {main && (
        <div className="pl-7 flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <label className={cx("inline-flex items-center gap-1.5 text-[11px]", i === 0 ? "text-slate-500" : "text-slate-300 cursor-pointer")} title={i === 0 ? "The first domain is always offered" : ""}>
            <input type="checkbox" className="accent-orange-500 w-3.5 h-3.5" checked={i === 0 || d.playlist} disabled={i === 0} onChange={(e) => onPlaylist(i, e.target.checked)} data-testid={`srv-domain-playlist-${i}`} />
            Oferecido nas playlists
          </label>
          {row ? <DomainSsl row={row} i={i} onCert={onCert} busy={certBusy} /> : <span className="text-[10px] text-slate-500">Salve para obter um certificado</span>}
        </div>
      )}
    </div>
  );
}

// a load balancer with no domain listed: the name of its SSL certificate (an sslip.io address or its own domain)
function CertDomain({ server, cert, onUse }) {
  return (
    <div className="flex items-center gap-2 px-3 py-2" data-testid="srv-domain-cert-row">
      <span className="w-5 shrink-0 text-[10px] font-mono text-slate-500">1</span>
      <div className="min-w-0 flex-1">
        <div className="font-mono text-xs text-slate-100 truncate" data-testid="srv-domain-cert-address">{cert.domain}<span className="ml-2 text-[10px] font-sans text-emerald-300">Do certificado SSL</span></div>
        <div className="text-[10px] text-slate-500" data-testid="srv-domain-cert-help">
          {cert.enabled ? `HTTPS viewers are sent to https://${cert.domain}:${server.https_port}; HTTP viewers to ${server.ip}:${server.http_port}.` : `SSL is off: viewers are sent to ${server.ip}:${server.http_port}.`} Add it to the list to send every viewer to this name.
        </div>
      </div>
      <Button className="h-7 px-2.5" icon={Plus} onClick={onUse} data-testid="srv-domain-cert-add-btn">Adicionar à lista</Button>
    </div>
  );
}

// Servers > Edit server > Domains & IPs, like XC VM: the ordered list is saved with the server (Save)
export function ServerDomains({ server, list, setList, saved = [], onCheck, busy, onCert, certBusy, cert }) {
  const toast = useToast();
  const [addr, setAddr] = useState("");
  const main = server.role === "main";
  const add = () => {
    const a = addr.trim().toLowerCase().replace(/\/+$/, "");
    if (!DOMAIN_RE.test(a)) return toast("Enter a domain or IP, e.g. tv.example.com, https://tv.example.com or http://tv.example.com:8080", "err");
    if (list.some((d) => d.address === a)) return toast("This domain is already in the list", "err");
    setList([...list, { address: a, playlist: true }]); setAddr("");
  };
  const move = (i, d) => { const x = [...list]; [x[i], x[i + d]] = [x[i + d], x[i]]; setList(x); };
  return (
    <div className="space-y-3" data-testid="srv-domains">
      <p className="text-[11px] text-slate-400" data-testid="srv-domains-help">{main ? HELP.main : HELP.lb(server)}</p>
      <div className="flex gap-2">
        <Input data-testid="srv-domain-input" value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="tv.example.com, https://tv.example.com or 203.0.113.10"
          onKeyDown={(e) => { if (e.key === "Enter" && addr.trim()) add(); }} />
        <Button icon={Plus} disabled={!addr.trim()} onClick={add} data-testid="srv-domain-add-btn">Adicionar</Button>
      </div>
      <div className="rounded-md border border-white/10 divide-y divide-white/5 bg-side" data-testid="srv-domain-list">
        {list.length === 0 && (!main && cert?.domain ? <CertDomain server={server} cert={cert} onUse={() => setList([{ address: cert.domain, playlist: true }])} />
          : <p className="px-3 py-3 text-[11px] text-slate-500" data-testid="srv-domain-empty">{main ? "No domain: playlists and apps use the address the app connected with." : `No domain: viewers are sent to ${server.ip}:${server.http_port}.`}</p>)}
        {list.map((d, i) => <DomainItem key={d.address} d={d} i={i} n={list.length} row={saved.find((r) => r.address === d.address)} main={main}
          busy={busy} certBusy={certBusy} onMove={move} onCheck={onCheck} onCert={onCert} onRemove={(k) => setList(list.filter((_, j) => j !== k))}
          onPlaylist={(k, on) => setList(list.map((x, j) => (j === k ? { ...x, playlist: on } : x)))} />)}
      </div>
    </div>
  );
}

// Resellers > Edit > Their own domain: typed or picked from the admin's domains, with the same indicative check
export function ResellerDomain({ value, onChange, domains = [] }) {
  const toast = useToast();
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true);
    try { setRes(await api("/admin/domains/check", { method: "POST", body: { address: value } })); } catch (e) { setRes(null); toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <Input data-testid="field-dns" list="reseller-dns-options" value={value || ""} onChange={(e) => { onChange(e.target.value); setRes(null); }} placeholder="tv.example.com or https://tv.example.com" />
        <datalist id="reseller-dns-options">{domains.map((d) => <option key={d.address} value={d.address} />)}</datalist>
        <Button icon={Globe} loading={busy} disabled={!value} onClick={test} data-testid="reseller-dns-test-btn">Testar</Button>
      </div>
      {res && <div className="flex items-center gap-2 text-[11px] text-slate-400" data-testid="reseller-dns-test-result"><CheckBadge status={res.status} detail={res.detail} testid="reseller-dns-check" /><span className="truncate">{res.detail}</span></div>}
    </div>
  );
}

const byScheme = (b) => (b?.startsWith("https://") ? { http: null, https: b } : { http: b || null, https: null });

// the addresses a line's playlist can use: its reseller's domain, then the main server's domains offered for playlists
// (Edit server > Domains & IPs, the first one always), else the panel's address; each with HTTP and/or HTTPS
export const playlistOptions = (domains = [], fallback, ownerBase) => {
  const pl = domains.filter((d) => d.playlist || d.default);
  const all = [
    ...(ownerBase ? [{ key: "reseller", label: "Domínio do revendedor", ...byScheme(ownerBase) }] : []),
    ...(pl.length ? pl.map((d) => ({ key: d.address, label: d.address, def: d.default, http: d.http, https: d.https })) : [{ key: "panel", label: "Endereço do painel", def: true, ...byScheme(fallback) }]),
  ];
  return all.filter((x) => x.http || x.https);
};

// Lines > playlist: pick the domain (and HTTP or HTTPS), then copy or download the M3U
export function PlaylistModal({ title, opts, urlFor, onClose }) {
  const [sel, setSel] = useState(0);
  const [proto, setProto] = useState("https");
  useEffect(() => { setSel(0); setProto("https"); }, [opts]);
  const o = opts?.[sel];
  const p = o && ((proto === "https" && o.https) || !o.http) ? "https" : "http";
  const url = o ? urlFor(o[p]) : "";
  return (
    <Modal open={!!opts} onClose={onClose} title={title} wide testid="line-links-modal" footer={<Button variant="primary" onClick={onClose} data-testid="line-links-done-btn">Concluído</Button>}>
      <p className="text-[11px] text-slate-400">A mesma linha funciona em todos os domínios: escolha qual entregar a este cliente. A lista é definida em Servidores &gt; Editar servidor &gt; Domínios &amp; IPs.</p>
      <div className="grid sm:grid-cols-2 gap-2" data-testid="playlist-domains">
        {(opts || []).map((x, i) => (
          <button key={x.key} type="button" onClick={() => setSel(i)} data-testid={`playlist-domain-${i}`} data-selected={i === sel}
            className={cx("flex items-center gap-2 rounded-md border px-3 py-2 text-left transition-colors", i === sel ? "border-orange-500/60 bg-orange-500/10" : "border-white/10 bg-side hover:border-white/25")}>
            <span className={cx("w-3 h-3 rounded-full border shrink-0", i === sel ? "border-orange-400 bg-orange-500" : "border-slate-500")} />
            <span className="font-mono text-xs text-slate-100 truncate flex-1" title={x.label}>{x.label}</span>
            {x.def && <Star className="w-3 h-3 text-amber-300 shrink-0" aria-label="Padrão" />}
            {x.https && <Lock className="w-3 h-3 text-emerald-300 shrink-0" aria-label="HTTPS" data-testid={`playlist-domain-https-${i}`} />}
          </button>
        ))}
      </div>
      {o && (
        <div className="space-y-2">
          <div className="inline-flex p-0.5 rounded-lg bg-black/40 border border-white/10">
            {["http", "https"].map((k) => (
              <button key={k} type="button" disabled={!o[k]} onClick={() => setProto(k)} data-testid={`playlist-proto-${k}`} data-active={p === k}
                className={cx("px-3 h-7 rounded-md text-[11px] font-medium uppercase transition-colors disabled:opacity-40 disabled:cursor-not-allowed", p === k ? "bg-orange-600/25 text-orange-100" : "text-slate-400 hover:text-slate-200")}>{k}</button>
            ))}
          </div>
          {!o.https && <p className="text-[10px] text-slate-500" data-testid="playlist-no-https">HTTPS: obtenha um certificado para este domínio em Editar servidor &gt; Domínios &amp; IPs (o SSL precisa estar ligado).</p>}
          <div className="flex items-center gap-2 rounded-md bg-side border border-white/10 px-3 py-2">
            <span className="font-mono text-xs text-slate-100 truncate flex-1" data-testid="playlist-url">{url}</span>
            <CopyBtn text={url} what="M3U link" testid="playlist-copy" />
            <a href={url} target="_blank" rel="noreferrer" download title="Baixar" data-testid="playlist-download"
              className="h-7 w-7 inline-flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-white/10 transition-colors"><Download className="w-3.5 h-3.5" /></a>
          </div>
        </div>
      )}
    </Modal>
  );
}
