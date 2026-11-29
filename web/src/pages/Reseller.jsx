import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, CalendarPlus, Link2, Users, Clock, Activity, Coins, Gift, Search } from "lucide-react";
import { api, fmt } from "../api";
import { useAuth } from "../App";
import ResourcePage, { DataTable } from "../Resource";
import { BouquetOrder, Button, Card, CopyBtn, Field, IconBtn, Input, Modal, PageHead, Select, Status, Tabs, Textarea, cx, useCopy, useToast } from "../ui";
import { can } from "../perms";
import { RefundBtn } from "./Support";
import { Kpi } from "./Dashboard";
import { LINE_STATUS, lineCols, m3uUrl } from "./Business";
import { LogTable, activityCols, creditCols } from "./Logs";
import { useBranchOwners } from "../Filters";
import { PasswordCard } from "./Settings";

function usePackages() {
  const [p, setP] = useState([]);
  useEffect(() => { api("/reseller/packages").then(setP).catch(() => {}); }, []);
  return p;
}
const pkgLabel = (p) => `${p.name} — ${p.is_trial ? `${p.trial_hours}h trial, free` : `${p.duration_days} days, ${fmt.credits(p.credit_cost)} credits`} · ${p.max_connections} conn.`;

function Created({ line, onClose }) {
  const { info } = useAuth();
  if (!line) return null;
  const url = m3uUrl(info.public_url, line);
  const rows = [["Server", info.public_url], ["Username", line.username], ["Password", line.password], ["M3U link", url]];
  return (
    <Modal open onClose={onClose} title="Line ready" testid="line-created-modal" footer={<Button variant="primary" onClick={onClose} data-testid="line-created-done-btn">Done</Button>}>
      <p className="text-xs text-slate-400">Give these details to your customer. In TiviMate or IPTV Smarters choose “Xtream Codes” and enter server, username and password.</p>
      <div className="space-y-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center gap-2 rounded-md bg-side border border-white/10 px-3 py-2">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 w-20 shrink-0">{k}</span>
            <span className="font-mono text-xs text-slate-100 truncate flex-1" data-testid={`created-${k.toLowerCase().replace(" ", "-")}`}>{v}</span>
            <CopyBtn text={v} what={k} testid={`created-copy-${k.toLowerCase().replace(" ", "-")}`} />
          </div>
        ))}
      </div>
    </Modal>
  );
}

function NewLineForm({ onCreated, compact }) {
  const toast = useToast();
  const { refresh, user } = useAuth();
  const pk = usePackages();
  const [f, setF] = useState({ package_id: "", username: "", password: "", notes: "", bouquet_ids: null, lock_ip: "", lock_ua: "" });
  const pkg = pk.find((p) => String(p.id) === String(f.package_id));
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!f.package_id) return toast("Choose a package", "err");
    setBusy(true);
    try {
      const body = { ...f, package_id: Number(f.package_id) };
      if (!body.bouquet_ids) delete body.bouquet_ids;
      const l = await api("/reseller/lines", { method: "POST", body });
      setF({ ...f, username: "", password: "", notes: "", lock_ip: "", lock_ua: "" });
      refresh();
      onCreated(l);
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <div className="space-y-3" data-testid="new-line-form">
      <Field label="Package *"><Select data-testid="new-line-package-select" value={f.package_id} placeholder="Choose a package…" options={pk.map((p) => ({ value: p.id, label: pkgLabel(p) }))} onChange={(e) => setF({ ...f, package_id: e.target.value, bouquet_ids: null })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Username"><Input data-testid="new-line-username-input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} placeholder="Auto" /></Field>
        <Field label="Password"><Input data-testid="new-line-password-input" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="Auto" /></Field>
      </div>
      {pkg && can(user, "edit_bouquets") && (
        <Field label="Bouquets (in order)" hint="Keep only what the customer needs, in the order they will see it">
          <BouquetOrder options={pkg.bouquets || []} value={f.bouquet_ids ?? (pkg.bouquets || []).map((b) => b.id)} onChange={(x) => setF({ ...f, bouquet_ids: x })} testid="new-line-bouquets" />
        </Field>
      )}
      {can(user, "line_restrictions") && !compact && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Lock to IP"><Input data-testid="new-line-lock-ip-input" value={f.lock_ip} onChange={(e) => setF({ ...f, lock_ip: e.target.value })} placeholder="Optional" /></Field>
          <Field label="Lock to user agent"><Input data-testid="new-line-lock-ua-input" value={f.lock_ua} onChange={(e) => setF({ ...f, lock_ua: e.target.value })} placeholder="Optional" /></Field>
        </div>
      )}
      {!compact && <Field label="Notes"><Textarea data-testid="new-line-notes-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Customer name, phone…" /></Field>}
      <Button variant="primary" icon={Plus} loading={busy} onClick={submit} className="w-full h-9" data-testid="new-line-submit-btn">Create line</Button>
    </div>
  );
}

export function ResellerHome() {
  const { user } = useAuth();
  const [me, setMe] = useState(null);
  const [created, setCreated] = useState(null);
  const load = useCallback(() => api("/reseller/me").then(setMe).catch(() => {}), []);
  useEffect(() => { load(); }, [load, user.credits]);
  const s = me?.stats || {};
  const g = me?.group || {};
  return (
    <div className="space-y-5 rise" data-testid="reseller-dashboard">
      <PageHead title={`Hello, ${user.username}`} sub="Create and renew your customers' lines" />
      {me?.motd && <div className="rounded-lg p-3 border border-amber-500/30 bg-amber-500/5 text-xs text-amber-100 whitespace-pre-line" data-testid="reseller-motd">{me.motd}</div>}
      {g.notice && <div className="rounded-lg p-3 border border-blue-500/30 bg-blue-500/5 text-xs text-blue-100 whitespace-pre-line" data-testid="reseller-group-notice">{g.notice}</div>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi testid="reseller-kpi-credits" label="Credits" value={fmt.credits(user.credits)} icon={Coins} tone="green" />
        <Kpi testid="reseller-kpi-active" label="Active lines" value={s.active ?? "—"} sub={`${s.lines ?? 0} total`} icon={Users} tone="blue" />
        <Kpi testid="reseller-kpi-expiring" label="Expiring in 7 days" value={s.expiring_7d ?? "—"} sub={`${s.expired ?? 0} expired`} icon={Clock} tone={s.expiring_7d ? "amber" : "slate"} />
        <Kpi testid="reseller-kpi-connections" label="Watching now" value={s.connections ?? "—"} sub={`${s.trials_used ?? 0}/${g.trials_allowed ?? 0} trials this ${g.trials_period || "day"}`} icon={Activity} />
      </div>
      <div className="grid lg:grid-cols-[1fr_1.3fr] gap-3">
        <Card className="p-5 space-y-4">
          <h2 className="font-mono text-sm font-semibold flex items-center gap-2"><Plus className="w-4 h-4 text-blue-300" />New line</h2>
          <NewLineForm onCreated={(l) => { setCreated(l); load(); }} />
        </Card>
        <Card className="p-5">
          <div className="flex items-center justify-between mb-3"><h2 className="font-mono text-sm font-semibold flex items-center gap-2"><Gift className="w-4 h-4 text-amber-300" />Packages</h2>
            <Link to="/lines" className="text-[11px] text-blue-400 hover:underline" data-testid="reseller-lines-link">Manage my lines</Link></div>
          <PackageList />
        </Card>
      </div>
      <PasswordCard />
      <Created line={created} onClose={() => setCreated(null)} />
    </div>
  );
}

function PackageList() {
  const pk = usePackages();
  if (!pk.length) return <p className="text-[11px] text-slate-500">No package is available yet. Ask the administrator.</p>;
  return (
    <div className="grid sm:grid-cols-2 gap-2">
      {pk.map((p) => (
        <div key={p.id} className={cx("rounded-md border px-3 py-2.5", p.is_trial ? "border-amber-500/30 bg-amber-500/5" : "border-white/10 bg-side")} data-testid={`reseller-package-${p.id}`}>
          <div className="flex items-center justify-between"><span className="text-xs font-semibold">{p.name}</span><span className={cx("font-mono text-xs", p.is_trial ? "text-amber-300" : "text-emerald-300")}>{p.is_trial ? "Free" : `${fmt.credits(p.credit_cost)} cr`}</span></div>
          <div className="text-[11px] text-slate-500 font-mono mt-0.5">{p.is_trial ? `${p.trial_hours} hours` : `${p.duration_days} days`} · {p.max_connections} connection{p.max_connections > 1 ? "s" : ""}</div>
        </div>
      ))}
    </div>
  );
}

function ExtendModal({ line, onClose, onDone }) {
  const toast = useToast();
  const { refresh } = useAuth();
  const pk = usePackages().filter((p) => !p.is_trial);
  const [pid, setPid] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!pid) return toast("Choose a package", "err");
    setBusy(true);
    try { await api(`/reseller/lines/${line.id}/extend`, { method: "POST", body: { package_id: Number(pid) } }); toast(`${line.username} renewed`); refresh(); onDone(); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Modal open={!!line} onClose={onClose} title={`Renew · ${line?.username}`} testid="extend-modal"
      footer={<><Button onClick={onClose} data-testid="extend-cancel-btn">Cancel</Button><Button variant="primary" loading={busy} onClick={go} data-testid="extend-confirm-btn">Renew</Button></>}>
      <p className="text-xs text-slate-400">Current expiry: <span className="font-mono text-slate-200">{line?.expires_at ? fmt.dateTime(line.expires_at) : "never"}</span>. The new period is added from today or from the current expiry, whichever is later.</p>
      <Field label="Package"><Select data-testid="extend-package-select" value={pid} placeholder="Choose a package…" options={pk.map((p) => ({ value: p.id, label: pkgLabel(p) }))} onChange={(e) => setPid(e.target.value)} /></Field>
    </Modal>
  );
}

export function ResellerLines() {
  const { info, user } = useAuth();
  const copy = useCopy();
  const pk = usePackages();
  const [newOpen, setNewOpen] = useState(false);
  const [created, setCreated] = useState(null);
  const [ext, setExt] = useState(null);
  const [rk, setRk] = useState(0);
  const del = can(user, "delete_lines");
  const lock = can(user, "line_restrictions");
  const branch = useBranchOwners(user);
  const fields = [
    ...(can(user, "change_usernames") ? [{ key: "username", label: "Username" }] : []),
    ...(can(user, "change_passwords") ? [{ key: "password", label: "Password" }] : []),
    ...(lock ? [{ key: "lock_ip", label: "Lock to IP", placeholder: "Optional" }, { key: "lock_ua", label: "Lock to user agent", placeholder: "Optional" }] : []),
    ...(can(user, "edit_bouquets") ? [{ key: "bouquet_ids", label: "Bouquets (in order)", type: "custom", render: (v, set) => (
      <BouquetOrder options={pk.find((p) => p.id === v.package_id)?.bouquets || []} value={v.bouquet_ids} onChange={(x) => set("bouquet_ids", x)} testid="line-bouquets" />) }] : []),
    { key: "enabled", label: "Enabled", type: "toggle", toggleLabel: "Line can connect" },
    { key: "notes", label: "Notes", type: "textarea" },
  ];
  return (
    <>
      <ResourcePage testid="reseller-lines-page" title="My Lines" endpoint="/reseller/lines" canCreate={false} canDelete={del} reloadKey={rk} bulk={del ? ["enable", "disable", "delete"] : ["enable", "disable"]}
        header={() => <Button variant="primary" icon={Plus} onClick={() => setNewOpen(true)} data-testid="reseller-new-line-btn">New line</Button>}
        filters={[{ key: "status", label: "Any status", options: LINE_STATUS }, ...(branch.length > 1 ? [{ key: "owner_id", label: "All owners", options: () => branch }] : [])]}
        fields={fields}
        toBody={(f) => Object.fromEntries(fields.map((x) => [x.key, f[x.key]]))}
        columns={lineCols(user.has_children ? "reseller" : false, () => null)}
        rowActions={(r) => (
          <>
            <IconBtn icon={Link2} title="Copy M3U link" data-testid={`copy-m3u-${r.id}`} onClick={() => copy(m3uUrl(info.public_url, r), "M3U link")} />
            <IconBtn icon={CalendarPlus} title="Renew" tone="success" data-testid={`renew-line-${r.id}`} onClick={() => setExt(r)} />
            {del && !r.is_trial && <RefundBtn line={r} base="/reseller" onDone={() => setRk((x) => x + 1)} />}
          </>
        )}
      />
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="New line" testid="new-line-modal">
        <NewLineForm onCreated={(l) => { setNewOpen(false); setCreated(l); setRk((x) => x + 1); }} />
      </Modal>
      <ExtendModal line={ext} onClose={() => setExt(null)} onDone={() => { setExt(null); setRk((x) => x + 1); }} />
      <Created line={created} onClose={() => setCreated(null)} />
    </>
  );
}

function TransferModal({ r, onClose, onDone }) {
  const toast = useToast();
  const { refresh } = useAuth();
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (sign) => {
    const n = Number(amt);
    if (!n || n <= 0) return toast("Enter a positive amount", "err");
    setBusy(true);
    try { const x = await api(`/reseller/subresellers/${r.id}/credits`, { method: "POST", body: { amount: sign * n } }); toast(`${r.username}: ${fmt.credits(x.credits)} credits`); refresh(); onDone(); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Modal open={!!r} onClose={onClose} title={`Credits · ${r?.username}`} testid="sub-credits-modal"
      footer={<><Button variant="danger" loading={busy} onClick={() => go(-1)} data-testid="sub-credits-take-btn">Take back</Button><Button variant="success" loading={busy} onClick={() => go(1)} data-testid="sub-credits-give-btn">Give credits</Button></>}>
      <p className="text-xs text-slate-400">Credits move between your balance and this sub-reseller's balance (<span className="font-mono text-emerald-300" data-testid="sub-credits-balance">{fmt.credits(r?.credits)}</span> now).</p>
      <Field label="Amount"><Input data-testid="sub-credits-amount-input" type="number" min="0" step="0.5" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder="e.g. 10" /></Field>
    </Modal>
  );
}

export function SubResellers() {
  const { user, refresh } = useAuth();
  const [groups, setGroups] = useState([]);
  const [me, setMe] = useState(null);
  const [cr, setCr] = useState(null);
  const [rk, setRk] = useState(0);
  useEffect(() => { api("/reseller/groups").then(setGroups).catch(() => {}); api("/reseller/me").then(setMe).catch(() => {}); }, []);
  const price = me?.group?.subreseller_price || 0;
  const canCreate = can(user, "create_subresellers");
  const branch = useBranchOwners(user);
  return (
    <>
      <ResourcePage testid="subresellers-page" title="Sub-resellers" endpoint="/reseller/subresellers" reloadKey={rk} onSaved={refresh} canCreate={canCreate} canDelete={false} bulk={[]}
        sub={canCreate ? `Resellers working under you${price ? ` · a new one costs ${fmt.credits(price)} credits` : ""}` : "Resellers working under you"}
        createLabel="Add sub-reseller" defaults={{ enabled: true, group_id: groups[0]?.id ?? null }} toForm={(r) => ({ ...r, password: "" })}
        filters={[{ key: "enabled", label: "Any state", options: [{ value: "true", label: "Enabled" }, { value: "false", label: "Disabled" }] },
          { key: "group_id", label: "All groups", options: groups.map((g) => ({ value: g.id, label: g.name })) }, { key: "parent_id", label: "All owners", options: () => branch }]}
        toBody={(f) => { const b = { username: f.username, password: f.password, email: f.email, group_id: f.group_id, enabled: f.enabled, notes: f.notes }; if (!b.password) delete b.password; return b; }}
        fields={[
          { key: "username", label: "Username", required: true, show: (v) => !v.id },
          { key: "password", label: "Password", type: "password", hint: "At least 6 characters. Leave empty to keep it when editing." },
          { key: "email", label: "Email" },
          { key: "group_id", label: "Group", type: "select", placeholder: "Choose a group…", options: groups.map((g) => ({ value: g.id, label: g.name })) },
          { key: "enabled", label: "Enabled", type: "toggle", toggleLabel: "Can sign in" },
          { key: "notes", label: "Notes", type: "textarea" },
        ]}
        columns={[
          { key: "username", label: "Username", render: (r) => <span className="font-mono text-blue-300">{r.username}</span> },
          { key: "group_name", label: "Group", render: (r) => <span data-testid={`sub-group-${r.id}`}>{r.group_name}</span> },
          { key: "parent_name", label: "Under", render: (r) => <span className="text-slate-400">{r.parent_id === user.id ? "You" : r.parent_name}</span> },
          { key: "credits", label: "Credits", render: (r) => <span className="font-mono text-emerald-300" data-testid={`sub-credits-${r.id}`}>{fmt.credits(r.credits)}</span> },
          { key: "lines", label: "Lines", render: (r) => <span className="font-mono">{r.active_lines}<span className="text-slate-600">/{r.line_count}</span></span> },
          { key: "enabled", label: "State", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
        ]}
        rowActions={(r) => <IconBtn icon={Coins} title="Credits" tone="success" data-testid={`sub-credits-btn-${r.id}`} onClick={() => setCr(r)} />}
      />
      <TransferModal r={cr} onClose={() => setCr(null)} onDone={() => { setCr(null); setRk((x) => x + 1); }} />
    </>
  );
}

export function ResellerContent() {
  const [tab, setTab] = useState("live");
  const [items, setItems] = useState({});
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    if (items[tab]) return;
    api(`/reseller/content/${tab}`).then((d) => { setErr(""); setItems((x) => ({ ...x, [tab]: d })); })
      .catch((e) => { setErr(e.message); setItems((x) => ({ ...x, [tab]: [] })); });
  }, [tab, items]);
  const list = (items[tab] || []).filter((i) => !q || i.name.toLowerCase().includes(q.toLowerCase()) || (i.category || "").toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-4 rise" data-testid="reseller-content-page">
      <PageHead title="Content" sub="What your packages give: channels, movies and series" />
      <Card>
        <div className="flex flex-wrap items-center gap-2 p-3 border-b border-white/10">
          <Tabs testid="reseller-content-tab" value={tab} onChange={setTab} tabs={[["live", "Live"], ["movie", "Movies"], ["series", "Series"]]} />
          <div className="relative ml-auto w-56"><Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
            <Input data-testid="reseller-content-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="pl-8" /></div>
        </div>
        {err && <div className="px-3 py-2 text-xs text-rose-300 border-b border-white/10 flex items-center gap-2" data-testid="reseller-content-error">
          {err}<button type="button" className="underline" onClick={() => { setErr(""); setItems((x) => ({ ...x, [tab]: undefined })); }} data-testid="reseller-content-retry">Retry</button></div>}
        <DataTable testid="reseller-content-table" rows={list} loading={!items[tab]} columns={[
          { key: "name", label: "Name", render: (r) => <span className="inline-flex items-center gap-2">{r.logo ? <img src={r.logo} alt="" className="w-6 h-6 object-contain rounded" /> : <span className="w-6" />}{r.name}</span> },
          { key: "category", label: "Category", render: (r) => <span className="text-slate-400">{r.category || "—"}</span> },
        ]} />
        <div className="px-3 py-2 text-[11px] text-slate-500 font-mono" data-testid="reseller-content-total">{list.length} item(s)</div>
      </Card>
    </div>
  );
}

export function ResellerLogs() {
  const { user } = useAuth();
  const [tab, setTab] = useState("credits");
  const [meta, setMeta] = useState({});
  const branch = useBranchOwners(user);
  useEffect(() => { api("/reseller/logs/meta").then(setMeta).catch(() => {}); }, []);
  const dates = { key: "dates", type: "dates" };
  const FILTERS = {
    credits: [...(branch.length > 1 ? [{ key: "reseller_id", label: "All resellers", options: () => branch }] : []), dates],
    activity: [...(branch.length > 1 ? [{ key: "actor", label: "All resellers", options: () => (meta.actors || []).map((x) => ({ value: x, label: x })) }] : []),
      { key: "action", label: "All actions", options: () => (meta.actions || []).map((x) => ({ value: x, label: x })) }, dates],
  };
  return (
    <div className="space-y-4 rise" data-testid="reseller-logs-page">
      <PageHead title="Activity" sub="Actions and credit movements of you and your sub-resellers" />
      <Card>
        <div className="flex gap-2 p-3 border-b border-white/10">
          {[["credits", "Credits"], ["activity", "Actions"]].map(([k, l]) => (
            <button key={k} data-testid={`reseller-logs-tab-${k}`} onClick={() => setTab(k)} className={cx("px-3 h-8 rounded-md text-xs font-medium", tab === k ? "bg-blue-600/20 text-blue-200" : "text-slate-400 hover:text-slate-200")}>{l}</button>
          ))}
        </div>
        <LogTable key={tab} base="/reseller/logs" kind={tab} columns={tab === "credits" ? creditCols(branch.length > 1, false) : activityCols} filters={FILTERS[tab]} testid="reseller-logs" />
      </Card>
    </div>
  );
}
