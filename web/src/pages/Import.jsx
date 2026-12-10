import { useEffect, useRef, useState } from "react";
import { DatabaseZap, Search, Play, ShieldCheck, AlertTriangle, ChevronDown, Server, FileUp, FileCheck2, X, Loader2 } from "lucide-react";
import { api, fmt } from "../api";
import { Button, Card, Field, Input, PageHead, Status, cx, usePoll, useToast } from "../ui";
import { uploadBackup } from "./importUpload";

const KINDS = [
  ["categories", "Categorias", ["categories"]],
  ["live", "Live channels & radios", ["live", "radio"]],
  ["movies", "Filmes", ["movies"]],
  ["created", "Created channels", ["created"]],
  ["series", "Séries", ["series"]],
  ["episodes", "Episódios", ["episodes"]],
  ["bouquets", "Bouquets", ["bouquets"]],
  ["watch", "Watch folders (and genre categories)", ["watch"]],
  ["packages", "Pacotes", ["packages"]],
  ["groups", "Reseller groups", ["groups"]],
  ["resellers", "Resellers & sub-resellers", ["resellers"]],
  ["lines", "Linhas", ["lines"]],
  ["proxies", "Source proxies", ["proxies"]],
  ["epg", "EPG sources", ["epg"]],
  ["providers", "Provedores", ["providers"]],
];
const total = (info, keys) => keys.reduce((n, k) => n + (Number(info?.[k]) || 0), 0);

function SourceForm({ f, set }) {
  const [adv, setAdv] = useState(false);
  const v = (k) => (e) => set({ ...f, [k]: e.target.value });
  return (
    <div className="space-y-3" data-testid="import-source-form">
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Field label="Endereço do servidor"><Input value={f.host} onChange={v("host")} placeholder="203.0.113.10" data-testid="import-host" /></Field>
        <Field label="Porta SSH"><Input value={f.port} onChange={v("port")} inputMode="numeric" data-testid="import-port" /></Field>
        <Field label="Usuário SSH" hint="root, ou um usuário com sudo"><Input value={f.user} onChange={v("user")} placeholder="root" data-testid="import-user" /></Field>
        <Field label="Senha SSH" hint="Usado apenas nesta importação, nunca é salvo"><Input type="password" value={f.password} onChange={v("password")} autoComplete="new-password" data-testid="import-password" /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
        <span data-testid="import-auto-note">O banco de dados do painel é encontrado e aberto automaticamente: não é preciso senha de banco.</span>
        <button type="button" onClick={() => setAdv(!adv)} className="flex items-center gap-1 text-orange-300 hover:text-orange-200 transition-colors" data-testid="import-advanced-toggle">
          <ChevronDown className={cx("w-3.5 h-3.5 transition-transform", adv && "rotate-180")} />Advanced
        </button>
      </div>
      {adv && (
        <div className="grid sm:grid-cols-3 gap-3" data-testid="import-advanced">
          <Field label="Nome do banco" hint="Vazio: encontrado automaticamente"><Input value={f.db} onChange={v("db")} placeholder="Automático" data-testid="import-db" /></Field>
          <Field label="Usuário do banco" hint="Somente se o acesso automático falhar"><Input value={f.db_user} onChange={v("db_user")} placeholder="Automático" data-testid="import-db-user" /></Field>
          <Field label="Senha do banco"><Input type="password" value={f.db_password} onChange={v("db_password")} autoComplete="new-password" data-testid="import-db-password" /></Field>
        </div>
      )}
    </div>
  );
}

function Analysis({ info, kinds, setKinds }) {
  const flip = (k) => setKinds(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k]);
  const warn = [
    info.local_live > 0 && `${info.local_live} channel source(s) point to the old server itself (127.0.0.1): they will not play from NexPanel until you change them.`,
    info.local_vod > 0 && `${info.local_vod} movie / episode files are stored on the old servers: they are imported with their path but cannot play until the files are reachable from a NexPanel server.`,
    info.admins > 0 && `${info.admins} administrator account(s) are not imported: NexPanel keeps its own administrators.`,
  ].filter(Boolean);
  const boxes = (info.mag > 0 || info.enigma2 > 0) && `With the lines: ${info.mag || 0} MAG and ${info.enigma2 || 0} Enigma2 device(s), in MAG / Enigma2 devices (on their line).`;
  return (
    <div className="space-y-3" data-testid="import-analysis">
      <div className="text-[11px] text-slate-500" data-testid="import-version">Banco de dados encontrado: <span className="font-mono text-slate-300" data-testid="import-db-found">{info.db}</span>{info.access ? <> · access <span className="font-mono text-slate-300">{info.access}</span></> : null} · <span className="font-mono text-slate-300">{info.version}</span>{info.clearkey ? ` · ${info.clearkey} ClearKey channel(s): keys move into each channel's ClearKey field` : ""}</div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-1.5">
        {KINDS.filter(([k]) => (info.kinds || []).includes(k)).map(([k, label, keys]) => (
          <label key={k} className={cx("flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 cursor-pointer transition-colors", kinds.includes(k) ? "border-orange-500/40 bg-orange-600/10" : "border-white/10 hover:border-white/20")}>
            <span className="flex items-center gap-2"><input type="checkbox" className="accent-orange-500" checked={kinds.includes(k)} onChange={() => flip(k)} data-testid={`import-kind-${k}`} /><span className="text-xs">{label}</span></span>
            <span className="font-mono text-xs text-slate-300" data-testid={`import-count-${k}`}>{total(info, keys).toLocaleString()}</span>
          </label>
        ))}
      </div>
      {boxes && <div className="text-[11px] text-slate-400" data-testid="import-devices-note">{boxes}</div>}
      {warn.map((w, i) => <div key={i} className="flex gap-2 text-[11px] text-amber-300/90" data-testid={`import-warning-${i}`}><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{w}</div>)}
    </div>
  );
}

const LOCAL = [["lines", "line"], ["resellers", "reseller"], ["devices", "MAG / Enigma2 device"], ["live", "channel"], ["movies", "movie"], ["series", "series", "series"],
  ["episodes", "episode"], ["bouquets", "bouquet"], ["packages", "package"], ["categories", "category", "categories"], ["epg", "EPG source"], ["providers", "provider"]];
const localList = (local) => LOCAL.filter(([k]) => local?.[k] > 0)
  .map(([k, one, many]) => `${local[k].toLocaleString()} ${local[k] === 1 ? one : many || one + "s"}`).join(", ");

function ModeCard({ on, onClick, danger, title, text, testid }) {
  return (
    <button type="button" onClick={onClick} data-testid={testid}
      className={cx("text-left rounded-md border p-3 transition-colors", on ? (danger ? "border-rose-500/60 bg-rose-500/10" : "border-orange-500/50 bg-orange-600/10") : "border-white/10 hover:border-white/20")}>
      <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
        <span className={cx("w-3 h-3 rounded-full border", on ? (danger ? "border-rose-400 bg-rose-400" : "border-orange-400 bg-orange-400") : "border-slate-500")} />
        {danger && <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />}{title}
      </div>
      <div className="mt-1 text-[11px] text-slate-400">{text}</div>
    </button>
  );
}

// the panel already holds data: import only the differences, or replace it (backup first, typed confirmation)
function ModeChoice({ local, mode, setMode, word, setWord }) {
  const list = localList(local);
  return (
    <div className="space-y-2" data-testid="import-mode">
      <div className="text-[11px] text-slate-400" data-testid="import-local">This panel already holds {list}.</div>
      <div className="grid sm:grid-cols-2 gap-2">
        <ModeCard on={mode === "merge"} onClick={() => setMode("merge")} testid="import-mode-merge" title="Importar apenas as diferenças (recomendado)"
          text="Adds everything new and updates what changed since a previous import. Nothing already on this panel is deleted." />
        <ModeCard on={mode === "replace"} danger onClick={() => setMode("replace")} testid="import-mode-replace" title="Substituir o banco de dados atual"
          text="Deletes the current content and customers of this panel, then imports the selection." />
      </div>
      {mode === "replace" && (
        <div className="rounded-md border border-rose-500/50 bg-rose-500/10 p-3 space-y-2" data-testid="import-replace-warning">
          <div className="flex gap-2 text-xs font-semibold text-rose-200"><AlertTriangle className="w-4 h-4 shrink-0" />Warning: this permanently deletes {list} from this panel.</div>
          <ul className="list-disc pl-6 text-[11px] text-rose-100/85 space-y-0.5">
            <li>Os clientes conectados são desconectados e todos os canais são parados; então a seleção é importada.</li>
            <li>Suas contas de administrador, os grupos criados neste painel, servidores e configurações permanecem.</li>
            <li>Um backup completo do painel é salvo antes (página Backups): restaure-o para voltar atrás. Se o backup falhar, nada é apagado.</li>
          </ul>
          <Field label="Digite REPLACE para confirmar"><Input value={word} onChange={(e) => setWord(e.target.value)} placeholder="REPLACE" autoComplete="off" data-testid="import-replace-confirm-input" /></Field>
        </div>
      )}
    </div>
  );
}

const STAGE = { backup: "Saving a backup of this panel…", wipe: "Deleting the current content and customers…" };

function JobView({ id, onDone }) {
  const [j, setJ] = useState(null);
  const done = useRef(false);
  useEffect(() => { done.current = false; }, [id]);
  usePoll(() => {
    if (done.current) return;
    api(`/admin/import/jobs/${id}`).then((x) => { setJ(x); if (x.status !== "running") { done.current = true; onDone?.(); } }).catch(() => {});
  }, 2000, [id]);
  if (!j) return null;
  return (
    <Card className="p-4 space-y-3" data-testid="import-job">
      <div className="flex flex-wrap items-center gap-3">
        <Status value={j.status === "done" ? "done" : j.status === "failed" ? "failed" : "recording"} label={j.status === "running" ? "Running" : undefined} testid="import-job-status" />
        <span className="text-xs text-slate-400">Import #{j.id} · {j.source}</span>
        {j.mode === "replace" && <span className="px-1.5 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-[10px] text-rose-300" data-testid="import-job-mode">Substituir</span>}
        {j.status === "running" && j.stage && <span className="text-xs text-orange-300" data-testid="import-job-stage">{STAGE[j.stage] || `Importing ${j.stage}…`}</span>}
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-1.5">
        {[...KINDS, ["mag", "MAG devices"], ["enigma2", "Enigma2 devices"]].filter(([k]) => j.kinds.includes(k) || ((k === "mag" || k === "enigma2") && j.counts?.[k])).map(([k, label]) => {
          const c = j.counts?.[k];
          return (
            <div key={k} className="rounded-md border border-white/10 px-2.5 py-2" data-testid={`import-job-count-${k}`}>
              <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
              <div className="font-mono text-xs text-slate-200">{c ? `${c.read.toLocaleString()} read · ${c.new.toLocaleString()} new${c.skipped ? ` · ${c.skipped.toLocaleString()} skipped` : ""}` : j.stage === k ? "…" : "—"}</div>
            </div>
          );
        })}
      </div>
      {j.log && <pre className="text-[10px] font-mono text-slate-400 bg-black/30 rounded-md p-2 max-h-48 overflow-auto whitespace-pre-wrap" data-testid="import-job-log">{j.log}</pre>}
    </Card>
  );
}

function SourceTabs({ tab, setTab }) {
  return (
    <div className="inline-flex rounded-md border border-white/10 p-0.5" data-testid="import-tabs">
      {[["server", "From a server", Server], ["backup", "From a backup file", FileUp]].map(([k, label, Icon]) => (
        <button key={k} type="button" onClick={() => setTab(k)} data-testid={`import-tab-${k}`}
          className={cx("flex items-center gap-1.5 px-3 py-1.5 rounded text-xs transition-colors", tab === k ? "bg-orange-600/20 text-orange-200" : "text-slate-400 hover:text-slate-200")}>
          <Icon className="w-3.5 h-3.5" />{label}
        </button>
      ))}
    </div>
  );
}

function BackupPanel({ bk, reload }) {
  const toast = useToast();
  const [file, setFile] = useState(null);
  const [pct, setPct] = useState(null);
  const send = async () => {
    setPct(0);
    try { await uploadBackup(file, setPct); await api("/admin/import/backup/open", { method: "POST", body: {} }); setFile(null); }
    catch (e) { toast(e.message, "err"); }
    setPct(null); reload();
  };
  const close = async () => {
    try { await api("/admin/import/backup", { method: "DELETE" }); } catch (e) { toast(e.message, "err"); }
    reload();
  };
  const st = bk?.state || "idle";
  if (pct !== null) return (
    <div className="space-y-1.5" data-testid="import-backup-progress">
      <div className="text-xs text-slate-300">Sending {file?.name}… {pct}%</div>
      <div className="h-1.5 rounded bg-white/10 overflow-hidden"><div className="h-full bg-orange-500 transition-[width] duration-300" style={{ width: `${pct}%` }} /></div>
    </div>
  );
  if (st === "restoring" || st === "ready") return (
    <div className="flex flex-wrap items-center gap-3 text-xs" data-testid="import-backup-state">
      {st === "restoring" ? <Loader2 className="w-4 h-4 text-orange-400 animate-spin" /> : <FileCheck2 className="w-4 h-4 text-emerald-400" />}
      <span className="font-mono text-slate-200" data-testid="import-backup-name">{bk.name}</span>
      <span className="text-slate-400">{st === "restoring" ? `Opening the backup… ${fmt.dur(bk.elapsed)} (a few minutes for a big panel)` : "Backup open and ready to import"}</span>
      <Button icon={X} onClick={close} data-testid="import-backup-close-btn">{st === "restoring" ? "Cancel" : "Close the backup"}</Button>
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Arquivo de backup" hint="Backup de painel XC_VM / XUI: .sql ou .sql.gz (um backup NexPanel vai em Backups > Enviar um backup)">
          <input type="file" accept=".sql,.gz,.dump" onChange={(e) => setFile(e.target.files?.[0] || null)} data-testid="import-backup-file"
            className="block text-xs text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-white/10 file:px-3 file:py-1.5 file:text-xs file:text-slate-200 hover:file:bg-white/15" />
        </Field>
        <Button icon={FileUp} disabled={!file} onClick={send} data-testid="import-backup-upload-btn">Enviar e abrir</Button>
      </div>
      <div className="text-[11px] text-slate-500">O arquivo é comprimido no seu navegador e depois aberto no servidor do painel em um banco privado (registros e estatísticas do painel antigo são ignorados).</div>
      {st === "failed" && <div className="flex gap-2 text-[11px] text-rose-300" data-testid="import-backup-error"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{bk.error}</div>}
    </div>
  );
}

export default function Import() {
  const toast = useToast();
  const [tab, setTab] = useState("server");
  const [f, setF] = useState({ host: "", port: "22", user: "root", password: "", db: "", db_user: "", db_password: "" });
  const [info, setInfo] = useState(null);
  const [bk, setBk] = useState(null);
  const [kinds, setKinds] = useState([]);
  const [busy, setBusy] = useState("");
  const [job, setJob] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [local, setLocal] = useState(null);
  const [mode, setMode] = useState("merge");
  const [word, setWord] = useState("");
  const loadJobs = () => api("/admin/import/jobs").then(setJobs).catch(() => {});
  const loadBk = () => api("/admin/import/backup").then((x) => { setBk(x); return x; }).catch(() => null);
  useEffect(() => { loadJobs(); }, [job]);
  useEffect(() => { loadBk().then((x) => { if (x && x.state !== "idle") setTab("backup"); }); }, []);
  usePoll(() => { if (bk?.state === "restoring") loadBk(); }, 2000, [bk?.state]);
  const shown = tab === "server" ? info : bk?.state === "ready" ? bk.info : null;
  useEffect(() => { setKinds(shown?.kinds || []); }, [shown]);
  useEffect(() => { setMode("merge"); setWord(""); if (shown) api("/admin/import/local").then(setLocal).catch(() => setLocal(null)); }, [shown]);
  const hasData = !!localList(local);
  const replace = hasData && mode === "replace";
  const body = () => ({ ...f, port: Number(f.port) || 22 });
  const analyze = async () => {
    setBusy("analyze"); setInfo(null);
    try { setInfo(await api("/admin/import/analyze", { method: "POST", body: body() })); }
    catch (e) { toast(e.message, "err"); }
    setBusy("");
  };
  const start = async () => {
    setBusy("start");
    try {
      const m = replace ? { mode: "replace", confirm: word.trim() } : { mode: "merge" };
      const r = await api("/admin/import/start", { method: "POST", body: tab === "backup" ? { backup: true, kinds, ...m } : { ...body(), kinds, ...m } });
      setJob(r.id); setWord(""); toast(replace ? "Backup, then replacement started" : "Import started");
    } catch (e) { toast(e.message, "err"); }
    setBusy("");
  };
  return (
    <div className="space-y-5" data-testid="import-page">
      <PageHead title="Importar um painel" sub="Copia o conteúdo, pacotes, revendedores e linhas de um painel XC_VM ou XUI.one para o NexPanel, pelo próprio servidor ou por um de seus backups. O painel antigo é apenas lido." />
      <Card className="p-4 space-y-4">
        <SourceTabs tab={tab} setTab={setTab} />
        {tab === "server" ? (
          <>
            <SourceForm f={f} set={setF} />
            <div className="flex flex-wrap gap-2 items-center">
              <Button icon={Search} loading={busy === "analyze"} disabled={!f.host} onClick={analyze} data-testid="import-analyze-btn">Analisar o banco de dados</Button>
              <span className="flex items-center gap-1.5 text-[11px] text-slate-500"><ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />Somente leitura: nada é alterado no servidor antigo</span>
            </div>
          </>
        ) : <BackupPanel bk={bk} reload={loadBk} />}
        {shown && <Analysis info={shown} kinds={kinds} setKinds={setKinds} />}
        {shown && (
          <div className="rounded-md border border-orange-500/20 bg-orange-500/5 p-3 text-[11px] text-slate-300 space-y-1" data-testid="import-rules">
            <div>Nada inicia: os canais são importados sob demanda com o timeshift desligado (o número antigo de dias é mantido), fontes de EPG e provedores são importados desligados.</div>
            <div>Os revendedores mantêm senha e créditos. Rodar a importação novamente atualiza o que já foi importado, sem duplicar.</div>
          </div>
        )}
        {shown && hasData && <ModeChoice local={local} mode={mode} setMode={setMode} word={word} setWord={setWord} />}
        {shown && <Button variant={replace ? "danger" : "primary"} icon={replace ? AlertTriangle : Play} loading={busy === "start"}
          disabled={!kinds.length || (replace && word.trim() !== "REPLACE") || !!(job && jobs.find((x) => x.id === job)?.status === "running")}
          onClick={start} data-testid="import-start-btn">{replace ? "Back up, replace and import" : hasData ? "Import the differences" : "Import the selection"}</Button>}
      </Card>
      {job && <JobView id={job} onDone={loadJobs} />}
      {jobs.length > 0 && (
        <Card className="p-4" data-testid="import-history">
          <div className="flex items-center gap-2 mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400"><DatabaseZap className="w-3.5 h-3.5 text-orange-400" />Previous imports</div>
          <div className="divide-y divide-white/5">
            {jobs.map((x) => (
              <button key={x.id} type="button" onClick={() => setJob(x.id)} data-testid={`import-history-${x.id}`} className="w-full flex flex-wrap items-center gap-3 py-1.5 text-left text-xs hover:bg-white/5 transition-colors">
                <span className="font-mono text-slate-500">#{x.id}</span><span className="truncate">{x.source}</span>
                {x.mode === "replace" && <span className="px-1.5 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-[10px] text-rose-300">Substituir</span>}
                <Status value={x.status === "running" ? "recording" : x.status} label={x.status === "running" ? "Running" : undefined} />
                <span className="text-slate-500 font-mono text-[11px]">{fmt.dateTime(x.created_at)}</span>
              </button>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
