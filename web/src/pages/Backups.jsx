import { useEffect, useState } from "react";
import { Archive, Download, FileUp, RotateCcw, Trash2 } from "lucide-react";
import { api, auth, fmt } from "../api";
import { DB_BACKUP, uploadBackup } from "./importUpload";
import { Button, Card, Confirm, Field, IconBtn, Input, PageHead, useToast } from "../ui";

async function download(name) {
  const r = await fetch(`/api/admin/backups/${name}/download`, { headers: { Authorization: "Bearer " + auth.token } });
  if (!r.ok) throw new Error("Download failed");
  const url = URL.createObjectURL(await r.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

const PER_DAY = [1, 2, 3, 4, 6, 8, 12, 24];
const hh = (h) => `${String(h).padStart(2, "0")}:00`;
// the same spread as the server: N a day, evenly from the first hour
const times = (first, n) => [...Array(n)].map((_, i) => (Number(first || 0) + i * (24 / n)) % 24).sort((a, b) => a - b);

function Schedule({ d, reload }) {
  const toast = useToast();
  const [f, setF] = useState({ backup_hour: d.hour, backup_per_day: d.per_day || 1, backup_keep_days: d.keep_days });
  const save = async () => {
    const num = (x) => (x === "" || x === null || x === undefined ? null : Number(x));
    const label = { backup_hour: "First backup at", backup_per_day: "Backups per day", backup_keep_days: "Keep (days)" };
    try { await api("/admin/settings", { method: "PUT", body: { backup_hour: num(f.backup_hour), backup_per_day: num(f.backup_per_day), backup_keep_days: num(f.backup_keep_days) } }); toast("Saved"); reload(); }
    catch (e) { toast(e.data?.key ? `${label[e.data.key] || e.data.key}: ${e.data.reason}` : e.message, "err"); }
  };
  const n = Number(f.backup_per_day) || 1;
  const keep = Number(f.backup_keep_days) || 0;
  return (
    <div className="space-y-2" data-testid="backup-schedule">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Backups por dia">
          <select value={n} onChange={(e) => setF({ ...f, backup_per_day: Number(e.target.value) })} data-testid="backup-per-day-select"
            className="h-9 rounded-md border border-white/10 bg-slate-900/60 px-2.5 text-sm text-slate-100 focus:outline-none focus:border-orange-500/50">
            {PER_DAY.map((x) => <option key={x} value={x}>{x === 1 ? "1 (daily)" : `${x} (every ${24 / x} h)`}</option>)}
          </select>
        </Field>
        <Field label={n === 1 ? "Backup at (server hour)" : "First backup at (server hour)"}><Input type="number" min={0} max={23} value={f.backup_hour} onChange={(e) => setF({ ...f, backup_hour: e.target.value })} data-testid="backup-hour-input" /></Field>
        <Field label="Manter (dias)"><Input type="number" min={1} value={f.backup_keep_days} onChange={(e) => setF({ ...f, backup_keep_days: e.target.value })} data-testid="backup-keep-input" /></Field>
        <Button onClick={save} data-testid="backup-schedule-save">Salvar</Button>
      </div>
      <div className="text-[11px] text-slate-400" data-testid="backup-times">
        Backups at {times(f.backup_hour, n).map(hh).join(", ")} (server time){keep > 0 ? ` · about ${(n * keep).toLocaleString()} kept` : ""}
      </div>
    </div>
  );
}

// a backup downloaded from a NexPanel panel (this one before a reinstall, or another) sent back here, then restored from the list
function Upload({ reload }) {
  const toast = useToast();
  const [file, setFile] = useState(null);
  const [pct, setPct] = useState(null);
  const [pick, setPick] = useState(0); // a new input once sent (the old one keeps showing the file name)
  const send = async () => {
    setPct(0);
    try {
      await uploadBackup(file, setPct, DB_BACKUP);
      const r = await api("/admin/backups/upload/done", { method: "POST", body: { name: file.name } });
      toast(`Uploaded as ${r.name}: restore it from the list`); setFile(null); setPick((x) => x + 1); reload();
    } catch (e) { toast(e.message, "err"); }
    setPct(null);
  };
  return (
    <div className="space-y-2 border-t border-white/5 pt-4" data-testid="backup-upload">
      <div className="text-xs text-slate-300 font-medium">Enviar um backup</div>
      <p className="text-[11px] text-slate-500">Um arquivo .dump baixado da página Backups de um painel NexPanel (deste antes de reinstalar, ou de outro). Ele entra na lista abaixo; Restaurar substitui o banco deste painel por ele. Um backup XC_VM / XUI.one vai em Importar um painel.</p>
      <div className="flex flex-wrap items-center gap-3">
        <input key={pick} type="file" accept=".dump" onChange={(e) => setFile(e.target.files?.[0] || null)} data-testid="backup-upload-file"
          className="text-xs text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-white/10 file:px-3 file:py-1.5 file:text-xs file:text-slate-100" />
        <Button icon={FileUp} disabled={!file || pct !== null} loading={pct !== null} onClick={send} data-testid="backup-upload-btn">{pct !== null ? `Sending ${pct}%` : "Upload"}</Button>
      </div>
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
      <PageHead title="Backups" sub="O banco do painel é salvo neste servidor nos horários escolhidos (1 a 24 por dia) e os backups antigos são removidos automaticamente." />
      <Card className="p-4 space-y-4">
        {d && <Schedule d={d} reload={load} />}
        <Button variant="primary" icon={Archive} loading={busy} onClick={now} data-testid="backup-now-btn">Fazer backup agora</Button>
        <Upload reload={load} />
      </Card>
      <Card className="divide-y divide-white/5" data-testid="backup-list">
        {d && !d.items.length && <div className="p-4 text-xs text-slate-500">Nenhum backup ainda.</div>}
        {d?.items.map((b) => (
          <div key={b.name} className="flex items-center gap-3 p-3 text-xs" data-testid={`backup-row-${b.name}`}>
            <span className="font-mono text-slate-200 flex-1 truncate">{b.name}{/-mod-([a-z0-9_]+)\.dump$/.test(b.name) && <span className="ml-2 font-sans text-[10px] px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300" data-testid={`backup-module-${b.name}`}>before module {b.name.match(/-mod-([a-z0-9_]+)\.dump$/)[1]}</span>}</span>
            <span className="font-mono text-slate-400">{fmt.bytes(b.size)}</span>
            <IconBtn icon={Download} title="Baixar" onClick={() => download(b.name).catch((e) => toast(e.message, "err"))} data-testid={`backup-download-${b.name}`} />
            <IconBtn icon={RotateCcw} title="Restaurar" onClick={() => setAsk({ kind: "restore", name: b.name })} data-testid={`backup-restore-${b.name}`} />
            <IconBtn icon={Trash2} title="Excluir" onClick={() => setAsk({ kind: "delete", name: b.name })} data-testid={`backup-delete-${b.name}`} />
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
