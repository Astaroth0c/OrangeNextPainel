import { useState } from "react";
import { Plus, RefreshCw, Trash2, Globe, ChevronUp, ChevronDown } from "lucide-react";
import { api } from "../api";
import { Button, CopyBtn, IconBtn, Input, Modal, cx, useToast } from "../ui";

// the indicative check of a domain: it is saved whatever the answer
const OK = "text-emerald-300 border-emerald-500/30 bg-emerald-500/10";
const WARN = "text-amber-300 border-amber-500/30 bg-amber-500/10";
const CHECK = {
  direct: [OK, "Reaches this server"],
  cloudflare: [OK, "Through Cloudflare"],
  proxy: [OK, "Through a proxy"],
  port_closed: [WARN, "Port closed"],
  no_dns: [WARN, "No DNS record"],
  unreachable: [WARN, "Not reaching yet"],
};

export function CheckBadge({ status, detail, testid }) {
  if (!status) return <span className="text-[10px] text-slate-500" data-testid={testid}>Not checked</span>;
  const [c, l] = CHECK[status] || CHECK.unreachable;
  return <span title={detail} data-testid={testid} data-status={status} className={cx("inline-flex px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap", c)}>{l}</span>;
}

export const DOMAIN_RE = /^(https?:\/\/)?(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}|\d{1,3}(\.\d{1,3}){3})(:\d{1,5})?$/;

const HELP = {
  main: "Every domain or IP your viewers use: pointed to this server, behind Cloudflare or behind a reverse proxy (no check needed, the badge is only a hint). The first one goes in playlists and apps; an app connected on another domain of the list keeps that domain. Write the full address (https://tv.example.com) when a proxy in front uses other ports than this server's.",
  lb: (s) => `Viewers of this load balancer are sent to the first one instead of its IP. Point it to ${s.ip}, or put Cloudflare or a reverse proxy in front that forwards to ${s.ip}:${s.http_port} and write the full address (https://lb1.example.com). HTTPS viewers get that https address, else the certificate of Domain & SSL.`,
};

function DomainItem({ a, i, n, row, first, busy, onMove, onCheck, onRemove }) {
  return (
    <div className="flex items-center gap-2 px-3 py-2" data-testid={`srv-domain-row-${i}`}>
      <span className="w-5 shrink-0 text-[10px] font-mono text-slate-500">{i + 1}</span>
      <div className="min-w-0 flex-1">
        <div className="font-mono text-xs text-slate-100 truncate" data-testid={`srv-domain-address-${i}`}>{a}{i === 0 && <span className="ml-2 text-[10px] font-sans text-blue-300" data-testid="srv-domain-first-label">{first}</span>}</div>
        <div className="font-mono text-[10px] text-slate-500 truncate" title={row?.check_detail}>{row ? row.base : "Checked after Save"}</div>
      </div>
      {row && <CheckBadge status={row.check_status} detail={row.check_detail} testid={`srv-domain-check-${i}`} />}
      <IconBtn icon={ChevronUp} title="Move up" disabled={i === 0} onClick={() => onMove(i, -1)} data-testid={`srv-domain-up-${i}`} />
      <IconBtn icon={ChevronDown} title="Move down" disabled={i === n - 1} onClick={() => onMove(i, 1)} data-testid={`srv-domain-down-${i}`} />
      {row && <IconBtn icon={RefreshCw} title="Check again" disabled={!!busy} className={busy === row.id ? "animate-spin" : ""} onClick={() => onCheck(row.id)} data-testid={`srv-domain-recheck-${i}`} />}
      <IconBtn icon={Trash2} title="Remove" tone="danger" onClick={() => onRemove(i)} data-testid={`srv-domain-remove-${i}`} />
    </div>
  );
}

// Servers > Edit server > Domains & IPs, like XC VM: the ordered list is saved with the server (Save)
export function ServerDomains({ server, list, setList, saved = [], onCheck, busy }) {
  const toast = useToast();
  const [addr, setAddr] = useState("");
  const main = server.role === "main";
  const add = () => {
    const a = addr.trim().toLowerCase().replace(/\/+$/, "");
    if (!DOMAIN_RE.test(a)) return toast("Enter a domain or IP, e.g. tv.example.com, https://tv.example.com or http://tv.example.com:8080", "err");
    if (list.includes(a)) return toast("This domain is already in the list", "err");
    setList([...list, a]); setAddr("");
  };
  const move = (i, d) => { const x = [...list]; [x[i], x[i + d]] = [x[i + d], x[i]]; setList(x); };
  return (
    <div className="space-y-3" data-testid="srv-domains">
      <p className="text-[11px] text-slate-400" data-testid="srv-domains-help">{main ? HELP.main : HELP.lb(server)}</p>
      <div className="flex gap-2">
        <Input data-testid="srv-domain-input" value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="tv.example.com, https://tv.example.com or 203.0.113.10"
          onKeyDown={(e) => { if (e.key === "Enter" && addr.trim()) add(); }} />
        <Button icon={Plus} disabled={!addr.trim()} onClick={add} data-testid="srv-domain-add-btn">Add</Button>
      </div>
      <div className="rounded-md border border-white/10 divide-y divide-white/5 bg-side" data-testid="srv-domain-list">
        {list.length === 0 && <p className="px-3 py-3 text-[11px] text-slate-500" data-testid="srv-domain-empty">{main ? "No domain: playlists and apps use the address the app connected with." : `No domain: viewers are sent to ${server.ip}:${server.http_port}.`}</p>}
        {list.map((a, i) => <DomainItem key={a} a={a} i={i} n={list.length} row={saved.find((r) => r.address === a)} first={main ? "Playlists & apps" : "Viewers are sent here"}
          busy={busy} onMove={move} onCheck={onCheck} onRemove={(k) => setList(list.filter((_, j) => j !== k))} />)}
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
        <Button icon={Globe} loading={busy} disabled={!value} onClick={test} data-testid="reseller-dns-test-btn">Test</Button>
      </div>
      {res && <div className="flex items-center gap-2 text-[11px] text-slate-400" data-testid="reseller-dns-test-result"><CheckBadge status={res.status} detail={res.detail} testid="reseller-dns-check" /><span className="truncate">{res.detail}</span></div>}
    </div>
  );
}

// the addresses a line's links can use: its reseller's domain, the default domain, then the other domains
export const linkBases = (domains = [], fallback, ownerBase) => {
  const def = domains.find((d) => d.default)?.base || fallback;
  const all = [...(ownerBase ? [{ label: "Reseller's domain", base: ownerBase }] : []), { label: "Default", base: def },
    ...domains.filter((d) => !d.default).map((d) => ({ label: d.address, base: d.base }))];
  return all.filter((x, i) => x.base && all.findIndex((y) => y.base === x.base) === i);
};

export function LinksModal({ title, items, onClose }) {
  return (
    <Modal open={!!items} onClose={onClose} title={title} wide testid="line-links-modal" footer={<Button variant="primary" onClick={onClose} data-testid="line-links-done-btn">Done</Button>}>
      <p className="text-[11px] text-slate-400">The same line works on every domain: pick the one to give to this customer.</p>
      <div className="space-y-2">
        {(items || []).map((x, i) => (
          <div key={x.url} className="flex items-center gap-2 rounded-md bg-side border border-white/10 px-3 py-2" data-testid={`line-link-${i}`}>
            <span className="text-[11px] text-slate-500 w-36 shrink-0 truncate" title={x.label}>{x.label}</span>
            <span className="font-mono text-xs text-slate-100 truncate flex-1" data-testid={`line-link-url-${i}`}>{x.url}</span>
            <CopyBtn text={x.url} what="M3U link" testid={`line-link-copy-${i}`} />
          </div>
        ))}
      </div>
    </Modal>
  );
}
