import { useState } from "react";
import { Coins, Link2, CalendarPlus, KeyRound } from "lucide-react";
import { api, fmt, lineStatus } from "../api";
import { useAuth } from "../App";
import ResourcePage, { useLookups } from "../Resource";
import { BouquetOrder, Button, CopyBtn, Field, Go, IconBtn, Input, Modal, Status, useCopy, useToast } from "../ui";
import { RefundBtn } from "./Support";
import { ExtendModal } from "../ExtendLine";

export const FORMATS = [{ value: "ts", label: "MPEG-TS" }, { value: "m3u8", label: "HLS" }];
export const m3uUrl = (base, l) => `${base}/get.php?username=${encodeURIComponent(l.username)}&password=${encodeURIComponent(l.password)}&type=m3u_plus&output=ts`;
export const LINE_STATUS = [["active", "Active"], ["disabled", "Disabled"], ["expired", "Expired"], ["trial", "Trial"], ["ministra", "Ministra (MAG)"], ["expiring", "Expiring soon"]].map(([value, label]) => ({ value, label }));
const bqField = { key: "bouquet_ids", label: "Bouquets (in order)", type: "custom", render: (v, set, l) => <BouquetOrder options={l?.bouquets || []} value={v.bouquet_ids} onChange={(x) => set("bouquet_ids", x)} testid="field-bouquet_ids" /> };

export const lineCols = (showOwner, ownerLink = (r) => (r.owner_id ? `/resellers?open=${r.owner_id}` : null)) => [
  { key: "username", label: "Username", sort: true, render: (r) => <span className="inline-flex items-center gap-1"><span className="font-mono text-blue-300">{r.username}</span><CopyBtn text={r.username} what="Username" testid={`copy-user-${r.id}`} /></span> },
  { key: "password", label: "Password", render: (r) => <span className="inline-flex items-center gap-1"><span className="font-mono text-slate-400">{r.password}</span><CopyBtn text={r.password} what="Password" testid={`copy-pass-${r.id}`} /></span> },
  { key: "status", label: "Status", render: (r) => <Status value={lineStatus(r)} testid={`line-status-${r.id}`} /> },
  ...(showOwner ? [{ key: "owner_name", label: "Owner", render: (r) => <Go to={ownerLink(r)} testid={`line-owner-${r.id}`} className="text-slate-400">{r.owner_name || "Admin"}</Go> }] : []),
  { key: "package_name", label: "Package", render: (r) => <Go to={showOwner === true && r.package_id ? `/packages?open=${r.package_id}` : null} testid={`line-package-${r.id}`} className="text-slate-400">{r.package_name || "—"}</Go> },
  { key: "expires_at", label: "Expires", sort: true, render: (r) => <span className="font-mono">{r.expires_at ? fmt.date(r.expires_at) : "Never"}</span> },
  { key: "conns", label: "Conn.", render: (r) => <span className="font-mono"><span className={r.active_cons ? "text-emerald-300" : "text-slate-500"}>{r.active_cons ?? 0}</span><span className="text-slate-600">/{r.max_connections}</span></span> },
  { key: "last_seen", label: "Last seen", render: (r) => <span className="font-mono text-slate-500">{fmt.dateTime(r.last_seen)}</span> },
];

export function Lines() {
  const { info } = useAuth();
  const [lk] = useLookups();
  const copy = useCopy();
  const toast = useToast();
  const [ext, setExt] = useState(null);
  return (
    <>
    <ResourcePage testid="lines-page" title="Lines" sub="Subscriber accounts used in TiviMate, IPTV Smarters and other Xtream apps" endpoint="/admin/lines"
      lookups={lk} createLabel="Add line" modalWide bulk={["enable", "disable", "extend", "delete"]}
      defaults={{ enabled: true, is_trial: false, max_connections: 1, allowed_formats: ["ts", "m3u8"], bouquet_ids: [] }}
      toBody={(f) => { const b = { ...f }; ["owner_name", "package_name", "active_cons", "last_seen", "last_ip"].forEach((k) => delete b[k]); return b; }}
      filters={[{ key: "status", label: "Any status", options: LINE_STATUS }, { key: "owner_id", label: "All owners", options: (l) => [{ value: "none", label: "Admin" }, ...(l.resellers || []).map((r) => ({ value: r.id, label: r.name }))] },
        { key: "package_id", label: "All packages", options: (l) => (l.packages || []).map((p) => ({ value: p.id, label: p.name })) }]}
      fields={[
        { key: "username", label: "Username", placeholder: "Leave empty to generate" },
        { key: "password", label: "Password", placeholder: "Leave empty to generate" },
        { key: "owner_id", label: "Reseller", type: "select", optionsFrom: (l) => (l.resellers || []).map((r) => ({ value: r.id, label: r.name })), placeholder: "Admin (no reseller)" },
        { key: "package_id", label: "Package (label only)", type: "select", optionsFrom: (l) => (l.packages || []).map((p) => ({ value: p.id, label: p.name })) },
        { key: "expires_at", label: "Expires at", type: "datetime", hint: "Empty = never expires" },
        { key: "max_connections", label: "Max connections", type: "number" },
        bqField,
        { key: "allowed_formats", label: "Allowed live formats", type: "multiselect", options: FORMATS },
        { key: "lock_ip", label: "Lock to IP", placeholder: "Optional" },
        { key: "lock_ua", label: "Lock to user agent", placeholder: "Optional" },
        { key: "is_trial", label: "Trial", type: "toggle", toggleLabel: "Trial line" },
        { key: "enabled", label: "Enabled", type: "toggle", toggleLabel: "Line can connect" },
        { key: "notes", label: "Notes", type: "textarea" },
      ]}
      columns={lineCols(true)}
      rowActions={(r, ctx) => (
        <>
          <IconBtn icon={Link2} title="Copy M3U link" data-testid={`copy-m3u-${r.id}`} onClick={() => copy(m3uUrl(info.public_url, r), "M3U link")} />
          <IconBtn icon={CalendarPlus} title="Renew with a package" tone="success" data-testid={`extend-line-${r.id}`} onClick={() => setExt({ line: r, reload: ctx.reload })} />
          {r.owner_id && !r.is_trial && <RefundBtn line={r} base="/admin" onDone={ctx.reload} />}
        </>
      )}
    />
    <ExtendModal line={ext?.line} base="/admin" packages={lk.packages} toast={toast} onClose={() => setExt(null)} onDone={() => { ext.reload(); setExt(null); }} />
    </>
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
      footer={<><Button variant="danger" loading={busy} onClick={() => go(-1)} data-testid="credits-remove-btn">Remove</Button><Button variant="success" loading={busy} onClick={() => go(1)} data-testid="credits-add-btn">Add credits</Button></>}>
      <div className="rounded-md bg-side border border-white/10 p-3 flex items-center justify-between">
        <span className="text-xs text-slate-400">Current balance</span>
        <span className="font-mono text-lg font-bold text-emerald-300" data-testid="credits-balance">{fmt.credits(r?.credits)}</span>
      </div>
      <Field label="Amount"><Input data-testid="credits-amount-input" type="number" min="0" step="0.5" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder="e.g. 10" /></Field>
      <Field label="Reason"><Input data-testid="credits-reason-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Payment received" /></Field>
    </Modal>
  );
}

export function Resellers() {
  const [lk] = useLookups();
  const [cr, setCr] = useState(null);
  const [rk, setRk] = useState(0);
  return (
    <>
      <ResourcePage testid="resellers-page" title="Resellers" sub="Resellers and their sub-resellers buy lines with credits; their group decides what they can do" endpoint="/admin/resellers" createLabel="Add reseller" reloadKey={rk}
        lookups={lk} defaults={{ enabled: true, group_id: 2, parent_id: null }}
        toBody={(f) => { const b = { ...f }; ["credits", "line_count", "active_lines", "last_login", "role", "group_name", "parent_name", "sub_count", "max_trials_per_day"].forEach((k) => delete b[k]); if (!b.password) delete b.password; return b; }}
        toForm={(r) => ({ ...r, password: "" })}
        filters={[{ key: "enabled", label: "Any state", options: [{ value: "true", label: "Enabled" }, { value: "false", label: "Disabled" }] },
          { key: "group_id", label: "All groups", options: (l) => (l.groups || []).filter((g) => !g.is_admin).map((g) => ({ value: g.id, label: g.name })) },
          { key: "parent_id", label: "All owners", options: (l) => [{ value: "none", label: "Admin (top level)" }, ...(l.resellers || []).map((r) => ({ value: r.id, label: r.name }))] }]}
        fields={[
          { key: "username", label: "Username", required: true },
          { key: "password", label: "Password", hint: "At least 6 characters. Leave empty to keep the current password." },
          { key: "email", label: "Email" },
          { key: "group_id", label: "Group", type: "select", placeholder: "Choose a group…", optionsFrom: (l) => (l.groups || []).filter((g) => !g.is_admin).map((g) => ({ value: g.id, label: g.name })) },
          { key: "parent_id", label: "Owner", type: "select", placeholder: "None (main reseller)", hint: "Make it a sub-reseller of another reseller",
            optionsFrom: (l, v) => { const rs = l.resellers || []; const below = new Set(v.id ? [v.id] : []);
              for (let grew = true; grew;) { grew = false; rs.forEach((r) => { if (r.parent_id && below.has(r.parent_id) && !below.has(r.id)) { below.add(r.id); grew = true; } }); }
              return rs.filter((r) => !below.has(r.id)).map((r) => ({ value: r.id, label: r.name })); } },
          { key: "enabled", label: "Enabled", type: "toggle", toggleLabel: "Can sign in" },
          { key: "notes", label: "Notes", type: "textarea" },
        ]}
        columns={[
          { key: "username", label: "Username", sort: true, render: (r) => <span className="font-mono text-blue-300">{r.username}</span> },
          { key: "credits", label: "Credits", sort: true, render: (r) => <span className="font-mono text-emerald-300" data-testid={`reseller-credits-${r.id}`}>{fmt.credits(r.credits)}</span> },
          { key: "lines", label: "Lines", render: (r) => <Go to={`/lines?owner_id=${r.id}`} testid={`reseller-lines-${r.id}`} className="font-mono">{r.active_lines}<span className="text-slate-600">/{r.line_count}</span></Go> },
          { key: "group_name", label: "Group", render: (r) => <span data-testid={`reseller-group-${r.id}`}>{r.group_name || "—"}</span> },
          { key: "parent_name", label: "Owner", render: (r) => <Go to={r.parent_id ? `/resellers?open=${r.parent_id}` : null} testid={`reseller-owner-${r.id}`} className="text-slate-400">{r.parent_name || "—"}</Go> },
          { key: "sub_count", label: "Subs", render: (r) => <span className="font-mono text-slate-400">{r.sub_count}</span> },
          { key: "enabled", label: "State", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
          { key: "last_login", label: "Last login", render: (r) => <span className="font-mono text-slate-500">{fmt.dateTime(r.last_login)}</span> },
        ]}
        rowActions={(r) => <IconBtn icon={Coins} title="Manage credits" tone="success" data-testid={`reseller-credits-btn-${r.id}`} onClick={() => setCr(r)} />}
      />
      <CreditsModal r={cr} onClose={() => setCr(null)} onDone={() => { setCr(null); setRk((x) => x + 1); }} />
    </>
  );
}

export function Packages() {
  const [lk] = useLookups();
  return (
    <ResourcePage testid="packages-page" title="Packages" sub="What resellers can sell: duration, connections, bouquets and credit price" endpoint="/admin/packages" lookups={lk} createLabel="Add package"
      defaults={{ enabled: true, is_trial: false, duration_days: 30, trial_hours: 24, max_connections: 1, credit_cost: 1, allowed_formats: ["ts", "m3u8"], bouquet_ids: [] }}
      fields={[
        { key: "name", label: "Name", required: true },
        { key: "is_trial", label: "Trial package", type: "toggle", toggleLabel: "Free trial (no credits)" },
        { key: "duration_days", label: "Duration (days)", type: "number", show: (v) => !v.is_trial },
        { key: "trial_hours", label: "Trial length (hours)", type: "number", show: (v) => v.is_trial },
        { key: "credit_cost", label: "Credit cost", type: "number", step: "0.01", show: (v) => !v.is_trial },
        { key: "max_connections", label: "Max connections", type: "number" },
        bqField,
        { key: "allowed_formats", label: "Allowed live formats", type: "multiselect", options: FORMATS },
        { key: "enabled", label: "Enabled", type: "toggle", toggleLabel: "Visible to resellers" },
      ]}
      columns={[
        { key: "name", label: "Name", render: (r) => <span className="font-medium">{r.name}</span> },
        { key: "type", label: "Type", render: (r) => <Status value={r.is_trial ? "trial" : "active"} label={r.is_trial ? "Trial" : "Paid"} /> },
        { key: "duration", label: "Duration", render: (r) => <span className="font-mono">{r.is_trial ? `${r.trial_hours} h` : `${r.duration_days} days`}</span> },
        { key: "max_connections", label: "Connections", render: (r) => <span className="font-mono">{r.max_connections}</span> },
        { key: "credit_cost", label: "Cost", render: (r) => <span className="font-mono text-emerald-300">{r.is_trial ? "Free" : fmt.credits(r.credit_cost)}</span> },
        { key: "bouquets", label: "Bouquets", render: (r) => <span className="font-mono text-slate-400">{(r.bouquet_ids || []).length}</span> },
        { key: "enabled", label: "State", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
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

// SOCKS5 / HTTP proxies used to fetch channel sources (shown in the Proxies page)
export function SourceProxies({ openNew }) {
  return (
    <ResourcePage testid="proxies-page" compact title="SOCKS5 / HTTP proxies" sub="Used by your servers to fetch channel sources. Pick one on each channel, movie or episode." endpoint="/admin/proxies"
      canCreate={false} openNew={openNew} createLabel="Add proxy" defaults={{ enabled: true, type: "socks5" }}
      toForm={(r) => ({ ...r, ...pxParse(r.url) })}
      toBody={({ type, host, port, username, password, ...f }) => ({ ...f, url: pxUrl({ type, host, port, username, password }) })}
      fields={[
        { key: "name", label: "Name", required: true, placeholder: "SOCKS Paris" },
        { key: "type", label: "Type", type: "select", options: PX_TYPES, noEmpty: true, stringValue: true },
        { key: "host", label: "Host", required: true, placeholder: "1.2.3.4 or proxy.example.com" },
        { key: "port", label: "Port", type: "number", required: true, placeholder: "1080" },
        { key: "username", label: "Username", hint: "Leave empty if the proxy has no login" },
        { key: "password", label: "Password", type: "password" },
        { key: "enabled", label: "Enabled", type: "toggle" },
        { key: "notes", label: "Notes", type: "textarea" },
      ]}
      columns={[
        { key: "name", label: "Name", render: (r) => <span className="inline-flex items-center gap-2 font-medium"><KeyRound className="w-3.5 h-3.5 text-purple-300" />{r.name}</span> },
        { key: "type", label: "Type", render: (r) => <span data-testid={`src-proxy-type-${r.id}`} className="font-mono text-[11px] px-1.5 py-0.5 rounded border border-white/10 text-slate-300">{pxParse(r.url).type.toUpperCase()}</span> },
        { key: "url", label: "Address", render: (r) => { const p = pxParse(r.url); return <span data-testid={`src-proxy-addr-${r.id}`} className="font-mono text-[11px] text-slate-400">{p.host}:{p.port}{p.username ? " · with login" : ""}</span>; } },
        { key: "enabled", label: "State", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
      ]}
    />
  );
}
