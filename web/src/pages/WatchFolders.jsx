import { FolderSearch, ListChecks, FolderOpen } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api, fmt } from "../api";
import ResourcePage, { useLookups } from "../Resource";
import { Card, Go, IconBtn, PageHead, Tabs } from "../ui";
import { GenreMap } from "./GenreMap";
import { WatchLogs } from "./WatchLogs";

const KINDS = [{ value: "movie", label: "Filmes" }, { value: "series", label: "Séries" }];
const LANGS = [["fr-CA", "Français (Canada)"], ["fr-FR", "Français (France)"], ["en-US", "English (US)"], ["en-GB", "English (UK)"], ["es-ES", "Español (España)"],
  ["es-MX", "Español (México)"], ["pt-BR", "Português (Brasil)"], ["pt-PT", "Português (Portugal)"], ["de-DE", "Deutsch"], ["it-IT", "Italiano"], ["nl-NL", "Nederlands"],
  ["pl-PL", "Polski"], ["ro-RO", "Română"], ["tr-TR", "Türkçe"], ["el-GR", "Ελληνικά"], ["ru-RU", "Русский"], ["ar-SA", "العربية"], ["hi-IN", "हिन्दी"],
  ["ja-JP", "日本語"], ["ko-KR", "한국어"], ["zh-CN", "中文"]].map(([value, label]) => ({ value, label }));
const TABS = [["details", "Detalhes"], ["categories", "Categorias"], ["bouquets", "Bouquets"], ["tmdb", "TMDB"], ["files", "Arquivos"]];
const EXTS = ["mp4", "mkv", "avi", "mpg", "flv", "3gp", "m4v", "wmv", "mov", "ts", "webm"].map((v) => ({ value: v, label: v }));
const PAGE_TABS = [["folders", "Pastas", FolderOpen], ["results", "Resultados", ListChecks]];
const serverOpts = (l) => (l.servers || []).map((s) => ({ value: s.id, label: s.role === "main" ? `${s.name} (main)` : s.name }));
const catOpts = (l, v) => (l.categories || []).filter((c) => c.kind === (v.kind || "movie")).map((c) => ({ value: c.id, label: c.name }));
const bqOpts = (l) => (l.bouquets || []).map((b) => ({ value: b.id, label: b.name }));
const placement = (r) => (r.category_name ? `Always ${r.category_name}` : `By genre (${r.genres_mapped})${r.fb_category_name ? ` · else ${r.fb_category_name}` : ""}`);

export default function WatchFolders() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") === "results" ? "results" : "folders";
  return (
    <div className="space-y-4 rise" data-testid="watch-folders-page">
      <PageHead title="Pastas Monitoradas" sub="Arquivos de vídeo soltos nessas pastas entram automaticamente como filmes ou episódios de séries, colocados em categorias pelo gênero do TMDB" />
      <Card className="p-2"><Tabs testid="wf-tab" value={tab} onChange={(k) => setSp({ tab: k })} tabs={PAGE_TABS} /></Card>
      {tab === "folders" ? <Folders /> : <WatchLogs folderId={Number(sp.get("folder_id")) || 0} />}
    </div>
  );
}

function Folders() {
  const [lk, reloadLk] = useLookups();
  const scan = async (r, ctx) => {
    try { await api(`/admin/watch_folders/${r.id}/scan`, { method: "POST" }); ctx.toast(`Scanning ${r.name}…`); setTimeout(ctx.reload, 4000); } catch (e) { ctx.toast(e.message, "err"); }
  };
  return (
    <ResourcePage compact lookups={lk} testid="watch-folders-list" title="Pastas" sub="Verificadas no servidor delas; o formato de cada arquivo é lido do próprio arquivo, nunca do nome"
      endpoint="/admin/watch_folders" createLabel="Add watch folder" formTabs={TABS} modalWide
      defaults={{ kind: "movie", server_id: 1, use_tmdb: true, scan_minutes: 60, enabled: true, bouquet_ids: [], fb_bouquet_ids: [], language: "",
        extensions: [], check_files: true, delete_missing: false, ignore_no_match: false, fallback_title: true, duplicate_tmdb: false, auto_upgrade: true, auto_subtitles: true, once: false, tvdb_fallback: true }}
      toForm={(r) => ({ ...r, genre_ready: r.genres_mapped > 0 || r.category_id || r.fb_category_id ? 1 : null })}
      toBody={({ genre_ready, ...f }) => f}
      filters={[{ key: "kind", label: "Todos os tipos", options: KINDS }]}
      fields={[
        { key: "name", label: "Nome", required: true, tab: "details" },
        { key: "kind", label: "Contains", type: "select", options: KINDS, placeholder: undefined, stringValue: true, hint: "Séries: arquivos nomeados como Serie S01E02 ou em pastas Serie/Temporada 1/", tab: "details" },
        { key: "server_id", label: "Servidor", type: "select", optionsFrom: serverOpts, placeholder: undefined, hint: "O servidor onde os arquivos ficam. Ele também os entrega aos espectadores.", tab: "details" },
        { key: "path", label: "Caminho da pasta", required: true, placeholder: "/home/media/filmes", hint: "Caminho absoluto naquele servidor, verificado com as subpastas", tab: "details" },
        { key: "scan_minutes", label: "Verificar a cada (minutos)", type: "number", tab: "details" },
        { key: "enabled", label: "Ativado", type: "toggle", toggleLabel: "Scan automatically", tab: "details" },
        { key: "once", label: "Importar uma vez", type: "toggle", toggleLabel: "Import this folder now, then stop watching it", hint: "Verificada em até um minuto e depois desligada (reative Ativado para verificar de novo)", tab: "details" },
        { key: "genre_ready", label: "Mapeamento de categorias", required: true, type: "custom", tab: "categories",
          render: (v, set, l) => <GenreMap form={v} set={set} lookups={l} reloadLookups={reloadLk} /> },
        { key: "category_id", label: "Sobrescrever categoria", type: "select", optionsFrom: catOpts, placeholder: "Sem sobrescrita (usar os gêneros)", hint: "Todo arquivo desta pasta vai para esta categoria, gêneros ignorados", tab: "categories" },
        { key: "fb_category_id", label: "Categoria reserva", type: "select", optionsFrom: catOpts, placeholder: "Sem reserva", hint: "Quando nenhum gênero do arquivo tem categoria, ou o TMDB não encontra nada", tab: "categories" },
        { key: "bouquet_ids", label: "Adicionar aos bouquets", type: "multiselect", optionsFrom: bqOpts, hint: "Sempre, além dos bouquets dos gêneros", tab: "bouquets" },
        { key: "fb_bouquet_ids", label: "Bouquets reserva", type: "multiselect", optionsFrom: bqOpts, hint: "Quando nem esta pasta nem os gêneros dão um bouquet", tab: "bouquets" },
        { key: "use_tmdb", label: "TMDB", type: "toggle", toggleLabel: "Fill title, poster, plot, year and genres from TMDB", tab: "tmdb" },
        { key: "language", label: "Idioma do TMDB", type: "select", options: LANGS, placeholder: "Configuração do painel (Configurações › Integrações)", stringValue: true, hint: "Idioma dos títulos, sinopses e pôsteres desta pasta", tab: "tmdb" },
        { key: "ignore_no_match", label: "Sem correspondência no TMDB", type: "toggle", toggleLabel: "Add the file anyway, with its file name", hint: "Desligado: o arquivo espera em Resultados até o TMDB encontrá-lo", tab: "tmdb" },
        { key: "fallback_title", label: "Nome da pasta", type: "toggle", toggleLabel: "Try the folder name when the file name finds nothing", tab: "tmdb" },
        { key: "tvdb_fallback", label: "TVDB", type: "toggle", toggleLabel: "Series TMDB does not have: use TVDB (Sonarr [tvdbid-N] folders)", show: (f) => f.kind === "series", hint: "A [tmdbid-N] / [tvdbid-N] id in the folder or file name is always used first (Radarr / Sonarr names)", tab: "tmdb" },
        { key: "duplicate_tmdb", label: "Duplicates", type: "toggle", toggleLabel: "Allow the same TMDB movie twice", hint: "Desligado: um filme (ou série) já no painel não é adicionado de novo; o existente é usado", tab: "tmdb" },
        { key: "extensions", label: "Allowed extensions", type: "multiselect", options: EXTS, hint: "Nada selecionado = todos os arquivos de vídeo", tab: "files" },
        { key: "check_files", label: "Conferir arquivos", type: "toggle", toggleLabel: "Skip unreadable or incomplete files until they are complete", hint: "The engine reads each new file's headers (real format, complete or still downloading)", tab: "files" },
        { key: "auto_upgrade", label: "Better copies", type: "toggle", toggleLabel: "Replace the file when a bigger copy of the same movie or episode appears", tab: "files" },
        { key: "auto_subtitles", label: "Legendas", type: "toggle", toggleLabel: "Add the .srt / .vtt files next to each video", tab: "files" },
        { key: "delete_missing", label: "Arquivos apagados", type: "toggle", toggleLabel: "Remove items whose file was deleted", hint: "Nunca executada quando a pasta parece vazia (disco não montado)", tab: "files" },
      ]}
      columns={[
        { key: "name", label: "Nome", render: (r) => <span className="font-medium">{r.name}</span> },
        { key: "server_name", label: "Servidor", render: (r) => <Go to="/servers" testid={`wf-server-${r.id}`} className="font-mono text-[11px] text-slate-400">{r.server_name}</Go> },
        { key: "path", label: "Path", className: "max-w-[260px] truncate", render: (r) => <span className="font-mono text-[11px] text-slate-300" title={r.path}>{r.path}</span> },
        { key: "kind", label: "Tipo", render: (r) => <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">{r.kind}</span> },
        { key: "category_id", label: "Categorias", className: "max-w-[220px] truncate", render: (r) => <span className="text-[11px] text-slate-300" title={placement(r)} data-testid={`wf-categories-${r.id}`}>{placement(r)}</span> },
        { key: "language", label: "Idioma", render: (r) => <span className="font-mono text-[11px] text-slate-400" data-testid={`wf-language-${r.id}`}>{r.language || "panel"}</span> },
        { key: "item_count", label: "Items", render: (r) => <Go to={r.kind === "movie" ? `/movies?watch_folder_id=${r.id}` : "/series"} testid={`wf-items-${r.id}`} className="font-mono text-orange-300">{r.item_count}</Go> },
        { key: "last_scan", label: "Last scan", render: (r) => <span className="font-mono text-slate-400">{fmt.dateTime(r.last_scan)}</span> },
        { key: "last_status", label: "Last scan result", className: "max-w-[260px] truncate", render: (r) => <span title={r.last_status} data-testid={`wf-status-${r.id}`} className={r.last_status.startsWith("Error") ? "text-[11px] text-rose-300" : "text-[11px] text-slate-400"}>{r.last_status || "never scanned"}</span> },
        { key: "problem_count", label: "Para conferir", render: (r) => <Go to={`/watch-folders?tab=results&folder_id=${r.id}`} testid={`wf-problems-${r.id}`} className={r.problem_count ? "font-mono text-amber-300" : "font-mono text-slate-500"}>{r.problem_count}</Go> },
      ]}
      rowActions={(r, ctx) => <IconBtn icon={FolderSearch} title="Escanear agora" data-testid={`wf-scan-${r.id}`} onClick={() => scan(r, ctx)} />}
    />
  );
}
