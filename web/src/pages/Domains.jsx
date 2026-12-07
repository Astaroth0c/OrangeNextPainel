import { useEffect, useState } from "react";
import { Plus, RefreshCw, Trash2, Globe } from "lucide-react";
import { api } from "../api";
import { Button, Confirm, CopyBtn, IconBtn, Input, Modal, cx, useToast } from "../ui";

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

const Pick = ({ on, onClick, testid }) => (
  <button type="button" onClick={onClick} data-testid={testid} aria-pressed={on} title={on ? "Default domain" : "Make it the default"}
    className={cx("h-4 w-4 shrink-0 rounded-full border-2 transition-colors", on ? "border-blue-400 bg-blue-500/60" : "border-slate-500 hover:border-slate-300")} />
);

function DomainRow({ r, busy, onDefault, onCheck, onDelete }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2" data-testid={`domain-row-${r.id}`}>
      <Pick on={r.default} onClick={() => !r.default && onDefault(r.address)} testid={`domain-default-${r.id}`} />
      <div className="min-w-0 flex-1">
        <div className="font-mono text-xs text-slate-100 truncate" data-testid={`domain-address-${r.id}`}>{r.address}{r.default && <span className="ml-2 text-[10px] font-sans text-blue-300">Default</span>}</div>
        <div className="font-mono text-[10px] text-slate-500 truncate" data-testid={`domain-base-${r.id}`} title={r.check_detail}>{r.base}</div>
      </div>
      <CheckBadge status={r.check_status} detail={r.check_detail} testid={`domain-check-${r.id}`} />
      <IconBtn icon={RefreshCw} title="Check again" disabled={!!busy} className={busy === `check-${r.id}` ? "animate-spin" : ""} onClick={onCheck} data-testid={`domain-recheck-${r.id}`} />
      <IconBtn icon={Trash2} title="Remove" tone="danger" disabled={!!busy} onClick={onDelete} data-testid={`domain-delete-${r.id}`} />
    </div>
  );
}

// Settings > Playlists & API: the domains viewers use; the default one goes in playlists and apps
export function DomainsField({ onDefault }) {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [addr, setAddr] = useState("");
  const [busy, setBusy] = useState(null);
  const [del, setDel] = useState(null);
  useEffect(() => { api("/admin/domains").then(setD).catch((e) => toast(e.message, "err")); }, [toast]);
  const run = async (key, path, opts) => {
    setBusy(key);
    try { const r = await api(path, opts); setD(r); onDefault(r.default); return true; } catch (e) { toast(e.message, "err"); return false; } finally { setBusy(null); }
  };
  const add = async () => { if (await run("add", "/admin/domains", { method: "POST", body: { address: addr } })) { setAddr(""); toast("Domain added"); } };
  const def = (address) => run("default", "/admin/domains/default", { method: "PUT", body: { address } });
  if (!d) return <p className="text-[11px] text-slate-500">Loading…</p>;
  return (
    <div className="space-y-2" data-testid="domains-field">
      <div className="rounded-md border border-white/10 divide-y divide-white/5 bg-side">
        <div className="flex items-center gap-3 px-3 py-2" data-testid="domain-row-none">
          <Pick on={!d.default} onClick={() => d.default && def("")} testid="domain-default-none" />
          <span className="text-xs text-slate-300">No default: the address the app connected with</span>
        </div>
        {d.rows.map((r) => <DomainRow key={r.id} r={r} busy={busy} onDefault={def}
          onCheck={() => run(`check-${r.id}`, `/admin/domains/${r.id}/check`, { method: "POST" })} onDelete={() => setDel(r)} />)}
      </div>
      <div className="flex gap-2">
        <Input data-testid="domain-add-input" value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="tv.example.com, https://tv.example.com or http://tv.example.com:8080"
          onKeyDown={(e) => { if (e.key === "Enter" && addr) add(); }} />
        <Button icon={Plus} loading={busy === "add"} disabled={!addr} onClick={add} data-testid="domain-add-btn">Add</Button>
      </div>
      <Confirm open={!!del} title="Remove this domain?" busy={!!busy} onCancel={() => setDel(null)}
        message={del?.default ? `${del.address} is the default domain: playlists will use the address the app connected with until you pick another one.` : `${del?.address} will no longer be offered for links.`}
        onConfirm={async () => { await run(`del-${del.id}`, `/admin/domains/${del.id}`, { method: "DELETE" }); setDel(null); }} />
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
