import { useEffect, useState } from "react";
import { Archive, Download, RotateCcw, Trash2 } from "lucide-react";
import { api, auth, fmt } from "../api";
import { Button, Card, Confirm, Field, IconBtn, Input, PageHead, useToast } from "../ui";

async function download(name) {
  const r = await fetch(`/api/admin/backups/${name}/download`, { headers: { Authorization: "Bearer " + auth.token } });
  if (!r.ok) throw new Error("Download failed");
  const url = URL.createObjectURL(await r.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

function Schedule({ d, reload }) {
  const toast = useToast();
  const [f, setF] = useState({ backup_hour: d.hour, backup_keep_days: d.keep_days });
  const save = async () => {
    const num = (x) => (x === "" || x === null || x === undefined ? null : Number(x));
    const label = { backup_hour: "Daily backup at", backup_keep_days: "Keep (days)" };
    try { await api("/admin/settings", { method: "PUT", body: { backup_hour: num(f.backup_hour), backup_keep_days: num(f.backup_keep_days) } }); toast("Saved"); reload(); }
    catch (e) { toast(e.data?.key ? `${label[e.data.key] || e.data.key}: ${e.data.reason}` : e.message, "err"); }
  };
  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="backup-schedule">
      <Field label="Daily backup at (server hour)"><Input type="number" min={0} max={23} value={f.backup_hour} onChange={(e) => setF({ ...f, backup_hour: e.target.value })} data-testid="backup-hour-input" /></Field>
      <Field label="Keep (days)"><Input type="number" min={1} value={f.backup_keep_days} onChange={(e) => setF({ ...f, backup_keep_days: e.target.value })} data-testid="backup-keep-input" /></Field>
      <Button onClick={save} data-testid="backup-schedule-save">Save</Button>
    </div>
  );
}

export default function Backups() {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null);
  const load = () => api("/admin/backups").then(setD).catch((e) => toast(e.message, "err"));
  useEffect(() => { load(); }, []);
  const now = async () => {
    setBusy(true);
    try { await api("/admin/backups", { method: "POST", body: {} }); toast("Backup done"); load(); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  const act = async () => {
    const { kind, name } = ask;
    setAsk(null);
    try {
      if (kind === "restore") { await api(`/admin/backups/${name}/restore`, { method: "POST", body: {} }); toast("Database restored"); }
      else { await api(`/admin/backups/${name}`, { method: "DELETE" }); toast("Backup deleted"); }
      load();
    } catch (e) { toast(e.message, "err"); }
  };
  return (
    <div className="space-y-5" data-testid="backups-page">
      <PageHead title="Backups" sub="The panel database is saved every day on this server and old backups are removed automatically." />
      <Card className="p-4 space-y-4">
        {d && <Schedule d={d} reload={load} />}
        <Button variant="primary" icon={Archive} loading={busy} onClick={now} data-testid="backup-now-btn">Back up now</Button>
      </Card>
      <Card className="divide-y divide-white/5" data-testid="backup-list">
        {d && !d.items.length && <div className="p-4 text-xs text-slate-500">No backup yet.</div>}
        {d?.items.map((b) => (
          <div key={b.name} className="flex items-center gap-3 p-3 text-xs" data-testid={`backup-row-${b.name}`}>
            <span className="font-mono text-slate-200 flex-1 truncate">{b.name}</span>
            <span className="font-mono text-slate-400">{fmt.bytes(b.size)}</span>
            <IconBtn icon={Download} title="Download" onClick={() => download(b.name).catch((e) => toast(e.message, "err"))} data-testid={`backup-download-${b.name}`} />
            <IconBtn icon={RotateCcw} title="Restore" onClick={() => setAsk({ kind: "restore", name: b.name })} data-testid={`backup-restore-${b.name}`} />
            <IconBtn icon={Trash2} title="Delete" onClick={() => setAsk({ kind: "delete", name: b.name })} data-testid={`backup-delete-${b.name}`} />
          </div>
        ))}
      </Card>
      {ask && (
        <Confirm open title={ask.kind === "restore" ? "Restore this backup?" : "Delete this backup?"}
          message={ask.kind === "restore" ? `The whole panel database is replaced by ${ask.name}. Changes made since then are lost.` : ask.name}
          onConfirm={act} onCancel={() => setAsk(null)} />
      )}
    </div>
  );
}
