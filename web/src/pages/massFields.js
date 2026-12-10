import { Radio, Film, Clapperboard, ListVideo, Users } from "lucide-react";
import { fmt } from "../api";
import { FORMATS, LINE_STATUS } from "./Business";
import { DAYS, restartText, restartProblem } from "./AutoRestart";
import { TMDB_LANGS } from "./Content";
import { countryName } from "../countries";

const CONTAINERS = ["mp4", "mkv", "avi", "ts", "m4v", "mov", "webm"].map((v) => ({ value: v, label: v }));
const STATES = [["online", "Online"], ["down", "Para baixo"], ["stopped", "Stopped"], ["starting", "Starting"], ["on_demand", "Sob demanda"], ["timeshift", "Timeshift"]]
  .map(([value, label]) => ({ value, label }));
const ENABLED = [{ value: "true", label: "Ativado" }, { value: "false", label: "Desativado" }];
const opts = (list) => (list || []).map((x) => ({ value: x.id, label: x.name }));
const cats = (kind) => (l) => opts((l.categories || []).filter((c) => c.kind === kind));
const yes = (r) => (r.enabled ? "yes" : "no");

// type: bool | int | text | notes | select | formats | list | expiry ; rel = can go up / down ; none = label of the empty choice
const F = {
  cat: (kind) => ({ key: "category_id", label: "Categoria", type: "select", options: cats(kind), none: "Sem categoria" }),
  enabled: (what) => ({ key: "enabled", label: "Ativado", type: "bool", hint: `Disabled ${what} cannot be watched`, on: "Enabled", off: "Disabled" }),
  proxy: { key: "proxy_id", label: "Proxy da fonte", type: "select", options: (l) => opts(l.proxies), none: "No proxy (direct)" },
  ua: { key: "user_agent", label: "User agent das fontes", type: "text", hint: "Vazio = user agent padrão" },
  headers: { key: "headers", label: "Cabeçalhos HTTP das fontes", type: "notes", hint: "Um cabeçalho por linha" },
  server: { key: "server_id", label: "Servidor", type: "select", options: (l) => opts(l.servers), none: "Nenhum" },
  container: { key: "container", label: "Container", type: "select", options: () => CONTAINERS },
  year: { key: "year", label: "Ano", type: "int" },
  genre: { key: "genre", label: "Genre", type: "text" },
  bouquets: { key: "bouquets", label: "Bouquets", type: "list", options: (l) => opts(l.bouquets) },
  others: (kind) => ({ key: "categories", label: "Outras categorias", type: "list", options: cats(kind), hint: "Categorias extra, além da principal" }),
  direct: { key: "direct_source", label: "Fonte direta", type: "bool", hint: "Os apps tocam a URL da fonte diretamente (só fontes URL)", on: "Direct", off: "Through the servers" },
  lang: { key: "tmdb_language", label: "Idioma do TMDB", type: "select", options: () => TMDB_LANGS, none: "Configuração do painel" },
  tmdb: (what) => ({ key: "tmdb", label: "Atualizar do TMDB", type: "tmdb", hint: `Runs in the background after applying (about 4 ${what} per second). Not undoable.` }),
};

export const KINDS = {
  streams: {
    label: "Canais ao vivo", one: "channel", icon: Radio, page: "streams",
    groups: ["General", "Playback", "Distribution", "Timeshift", "Guide (EPG)", "Provider"],
    cols: [{ key: "name", label: "Canal" }, { key: "category_name", label: "Categoria" },
      { key: "server_ids", label: "Servidores", render: (r, l) => (r.server_ids || []).map((i) => (l.servers || []).find((s) => s.id === i)?.name || `#${i}`).join(", ") || "—" },
      { key: "always_on", label: "Modo", render: (r) => (r.always_on ? "24/7" : "On demand") }, { key: "enabled", label: "Ativado", render: yes }],
    filters: (l) => [["category_id", "Todas as categorias", [{ value: "none", label: "Sem categoria" }, ...cats("live")(l)]],
      ["server_id", "Todos os servidores", [{ value: "none", label: "Sem servidor" }, ...opts(l.servers)]], ["state", "Qualquer situação", STATES], ["enabled", "Enabled or not", ENABLED]],
    fields: [
      { ...F.cat("live"), group: "General" }, { ...F.enabled("channels"), group: "General" }, { key: "notes", label: "Observações", type: "notes", rel: true, group: "General" },
      { key: "always_on", label: "Sempre no ar (24/7)", type: "bool", group: "Playback", hint: "Desligado = sob demanda: inicia no primeiro espectador", on: "24/7", off: "On demand" },
      { ...F.proxy, group: "Playback" }, { ...F.ua, group: "Playback" }, { ...F.headers, group: "Playback" },
      { key: "tree_fallback", label: "Usar a fonte quando o servidor principal cair", type: "bool", group: "Playback" },
      { key: "auto_restart", label: "Reinício automático", type: "restart", group: "Playback", hint: "Reinicia os canais no ar nestes dias, neste horário (fuso do painel). Nenhum dia = sem reinício programado" },
      { ...F.bouquets, group: "Distribution" }, { key: "servers", label: "Servidores", type: "list", options: (l) => opts(l.servers), group: "Distribution", hint: "Servidores que transmitem o canal" },
      { key: "tv_archive", label: "Timeshift (catch-up)", type: "bool", group: "Timeshift" }, { key: "tv_archive_days", label: "Dias de timeshift", type: "int", rel: true, group: "Timeshift" },
      { key: "archive_server_id", label: "Servidor de timeshift", type: "select", options: (l) => opts(l.servers), none: "Nenhum", group: "Timeshift" },
      { key: "epg_source_id", label: "Fonte do guia", type: "select", options: (l) => opts(l.epg_sources), none: "No guide source", group: "Guide (EPG)" },
      { key: "epg_lang", label: "Idioma do guia", type: "text", group: "Guide (EPG)", hint: "e.g. fr, en" },
      { key: "sync_name", label: "Nome segue o provedor", type: "bool", group: "Provider", hint: "Verificado a cada 15 minutos. Canais não importados de um provedor são vinculados pelo endereço da fonte (link do provedor)", on: "Follows", off: "Kept" },
      { key: "sync_logo", label: "Logo segue o provedor", type: "bool", group: "Provider", on: "Follows", off: "Kept" },
    ],
  },
  movies: {
    label: "Filmes", one: "movie", icon: Film, page: "movies",
    cols: [{ key: "name", label: "Filme" }, { key: "year", label: "Ano" }, { key: "category_name", label: "Categoria" }, { key: "container", label: "Container" }, { key: "enabled", label: "Ativado", render: yes }],
    filters: (l) => [["category_id", "Todas as categorias", [{ value: "none", label: "Sem categoria" }, ...cats("movie")(l)]], ["server_id", "Todos os servidores", opts(l.servers)], ["enabled", "Enabled or not", ENABLED]],
    groups: ["General", "TMDB", "Source", "Distribution"],
    fields: [{ ...F.cat("movie"), group: "General" }, { ...F.enabled("movies"), group: "General" }, { ...F.year, group: "General" }, { ...F.genre, group: "General" },
      { ...F.tmdb("movies"), group: "TMDB" }, { ...F.lang, group: "TMDB" },
      { ...F.proxy, group: "Source" }, { ...F.ua, group: "Source" }, { ...F.headers, group: "Source" }, { ...F.container, group: "Source" }, { ...F.server, group: "Source" },
      { ...F.direct, group: "Source" }, { ...F.others("movie"), group: "Distribution" }, { ...F.bouquets, group: "Distribution" }],
  },
  series: {
    label: "Séries", one: "series", icon: Clapperboard, page: "series",
    cols: [{ key: "name", label: "Séries" }, { key: "year", label: "Ano" }, { key: "category_name", label: "Categoria" }, { key: "episode_count", label: "Episódios" }, { key: "enabled", label: "Ativado", render: yes }],
    filters: (l) => [["category_id", "Todas as categorias", [{ value: "none", label: "Sem categoria" }, ...cats("series")(l)]], ["enabled", "Enabled or not", ENABLED]],
    groups: ["General", "TMDB", "Distribution"],
    fields: [{ ...F.cat("series"), group: "General" }, { ...F.enabled("series"), group: "General" }, { ...F.year, group: "General" }, { ...F.genre, group: "General" },
      { ...F.tmdb("series (with their seasons and episodes)"), group: "TMDB" }, { ...F.lang, group: "TMDB" },
      { ...F.others("series"), group: "Distribution" }, { ...F.bouquets, group: "Distribution" }],
  },
  episodes: {
    label: "Episódios", one: "episode", icon: ListVideo, page: "series", series: true,
    groups: ["General", "Move", "TMDB", "Source"],
    cols: [{ key: "title", label: "Episódio" }, { key: "season", label: "Temporada" }, { key: "episode", label: "Ep." }, { key: "container", label: "Container" }, { key: "enabled", label: "Ativado", render: yes }],
    filters: () => [],
    fields: [{ ...F.enabled("episodes"), group: "General" },
      { key: "series_id", label: "Mover para a série", type: "series", group: "Move", hint: "Os números de temporada e episódio permanecem" },
      { key: "season", label: "Mover para a temporada", type: "int", group: "Move" },
      { ...F.tmdb("series"), label: "Atualizar as séries deles do TMDB", group: "TMDB" },
      { ...F.container, group: "Source" }, { ...F.proxy, group: "Source" }, { ...F.server, group: "Source" }, { ...F.direct, group: "Source" }],
  },
  lines: {
    label: "Linhas", one: "line", icon: Users, page: "lines",
    groups: ["Subscription", "Account", "Access"],
    cols: [{ key: "username", label: "Usuário" }, { key: "owner_name", label: "Proprietário", render: (r) => r.owner_name || "Admin" }, { key: "package_name", label: "Pacote", render: (r) => r.package_name || "—" },
      { key: "max_connections", label: "Conn." }, { key: "expires_at", label: "Expira em", render: (r) => (r.expires_at ? fmt.expiry(r.expires_at) : "Never") }],
    filters: (l) => [["status", "Qualquer situação", LINE_STATUS], ["owner_id", "Todos os proprietários", [{ value: "none", label: "Admin" }, ...opts(l.resellers)]], ["package_id", "Todos os pacotes", opts(l.packages)]],
    fields: [
      { key: "expiry", label: "Validade / renovação", type: "expiry", group: "Subscription", hint: "Definir uma data, nunca expirar, somar dias ou renovar com um pacote" },
      { key: "max_connections", label: "Conexões máximas", type: "int", rel: true, min: 1, group: "Subscription" },
      { key: "package_id", label: "Pacote (só rótulo)", type: "select", options: (l) => opts(l.packages), none: "No package", group: "Subscription", hint: "Só o rótulo: use Renovar para aplicar um pacote" },
      { ...F.enabled("lines"), group: "Account" }, { key: "is_trial", label: "Trial", type: "bool", group: "Account", on: "Trial", off: "Paid" },
      { key: "force_proxy", label: "Forçar proxy (anti-bloqueio)", type: "bool", group: "Account", on: "Through a proxy", off: "Normal" },
      { key: "owner_id", label: "Proprietário (revendedor)", type: "select", options: (l) => opts(l.resellers), none: "Admin", group: "Account" },
      { key: "notes", label: "Observações", type: "notes", rel: true, group: "Account" },
      { ...F.bouquets, group: "Access" }, { key: "allowed_formats", label: "Formatos permitidos", type: "formats", group: "Access" },
      { key: "lock_ip", label: "IP travado", type: "text", group: "Access", hint: "Vazio = sem travamento de IP" }, { key: "lock_ua", label: "App travado (user agent)", type: "text", group: "Access", hint: "Vazio = sem travamento de app" },
      { key: "forced_country", label: "País forçado", type: "country", group: "Access", hint: "Desligado = sem travamento de país (a linha segue os países permitidos)" },
    ],
  },
};

export const fieldOf = (kind, key) => KINDS[kind].fields.find((f) => f.key === key);

// a package renewal sets these itself
export const RENEW_SETS = ["package_id", "max_connections", "allowed_formats", "bouquets", "is_trial"];
export const renewing = (changes) => changes.some((c) => c.key === "expiry" && c.mode === "renew");

export function newChange(f) {
  switch (f.type) {
    case "bool": return { key: f.key, value: true };
    case "int": return { key: f.key, mode: "set", value: "" };
    case "notes": return { key: f.key, mode: "set", value: "" };
    case "formats": return { key: f.key, value: ["ts", "m3u8"] };
    case "list": return { key: f.key, mode: "add", value: [] };
    case "expiry": return { key: f.key, mode: "extend", value: 30 };
    case "text": return { key: f.key, value: "" };
    case "country": return { key: f.key, value: "" };
    case "restart": return { key: f.key, value: { days: DAYS.map(([d]) => d), at: "04:00" } };
    case "tmdb": return { key: f.key, mode: "fill" };
    default: return { key: f.key, value: undefined };
  }
}

// what is still missing in a change (null = ready)
export function missing(c, f) {
  const num = (v, min = 0) => v !== "" && v !== null && v !== undefined && Number.isInteger(Number(v)) && Number(v) >= min;
  switch (f.type) {
    case "int": return num(c.value, c.mode === "set" ? f.min ?? 0 : 0) ? null : `Enter a whole number${c.mode === "set" && f.min ? ` (at least ${f.min})` : ""}`;
    case "select": return c.value === undefined ? "Choose a value" : null;
    case "list": return c.mode !== "replace" && !c.value.length ? "Pick at least one" : null;
    case "formats": return c.value.length ? null : "Keep at least one format";
    case "restart": return restartProblem(c.value);
    case "series": return c.value ? null : "Pick the series";
    case "notes": return c.mode === "append" && !c.value ? "Enter the line to add" : null;
    case "expiry": return { date: c.value ? null : "Pick a date", never: null, extend: Number(c.value) > 0 ? null : "Enter a number of days", renew: c.value ? null : "Choose a package" }[c.mode];
    default: return null;
  }
}

export function buildBody(kind, changes) {
  const set = {}, delta = {}, body = {};
  changes.forEach((c) => {
    const f = fieldOf(kind, c.key);
    if (f.type === "list") body[c.key] = { mode: c.mode, ids: c.value };
    else if (f.type === "tmdb") body.tmdb = c.mode;
    else if (f.type === "expiry") {
      if (c.mode === "date") set.expires_at = c.value;
      else if (c.mode === "never") set.expires_at = null;
      else if (c.mode === "extend") body.extend_days = Number(c.value);
      else body.renew_package_id = Number(c.value);
    } else if (f.type === "int") {
      if (c.mode === "set") set[c.key] = Number(c.value); else delta[c.key] = { op: c.mode, value: Number(c.value) };
    } else if (f.type === "notes" && c.mode === "append") delta[c.key] = { op: "append", value: c.value };
    else set[c.key] = c.value ?? null;
  });
  if (Object.keys(set).length) body.set = set;
  if (Object.keys(delta).length) body.delta = delta;
  return body;
}

// one sentence per change, for the summary
export function sentence(kind, c, l) {
  const f = fieldOf(kind, c.key);
  const v = (x) => show({ bouquets: "bouquet_ids", servers: "server_ids", categories: "category_ids" }[c.key] || c.key, x, l);
  switch (f.type) {
    case "list": return `${{ add: "Add to", remove: "Remove from", replace: "Only in" }[c.mode]} ${f.label.toLowerCase()}: ${v(c.value) || "none"}`;
    case "expiry": return { date: `Expiry set to ${fmt.dateTime(c.value)}`, never: "Never expires", extend: `Expiry +${c.value} days`, renew: `Renew with ${(l.packages || []).find((p) => p.id === Number(c.value))?.name || "a package"}` }[c.mode];
    case "int": return c.mode === "set" ? `${f.label} = ${c.value}` : `${f.label} ${c.mode === "add" ? "+" : "−"}${c.value}`;
    case "notes": return c.mode === "append" ? `${f.label}: add “${c.value}”` : c.value ? `${f.label} replaced` : `${f.label} cleared`;
    case "bool": return `${f.label}: ${c.value ? f.on || "Yes" : f.off || "No"}`;
    case "country": return `${f.label}: ${c.value ? `${countryName(c.value)} (${c.value})` : "Off"}`;
    case "restart": return `${f.label}: ${restartText(c.value) || "none"}`;
    case "tmdb": return c.mode === "replace" ? "Replace the info with TMDB" : "Fill the empty info from TMDB";
    case "series": return `Moved to series #${c.value}`;
    default: return `${f.label} = ${v(c.value)}`;
  }
}

const LOOK = { category_id: "categories", proxy_id: "proxies", server_id: "servers", archive_server_id: "servers", epg_source_id: "epg_sources", owner_id: "resellers", package_id: "packages" };
const NAMES = { category_ids: "Other categories", bouquet_ids: "Bouquets", server_ids: "Servers", expires_at: "Expiry", package_id: "Package", max_connections: "Max connections", allowed_formats: "Formats", is_trial: "Trial", enabled: "Enabled" };
export const keyLabel = (kind, k) => fieldOf(kind, k)?.label || NAMES[k] || k;

export function show(k, v, l) {
  if (k === "auto_restart") return restartText(v) || "none";
  if (v === null || v === undefined || v === "") return k === "owner_id" ? "Admin" : k === "expires_at" ? "Never" : "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (LOOK[k]) return (l[LOOK[k]] || []).find((x) => x.id === v)?.name || `#${v}`;
  if (k === "bouquet_ids" || k === "server_ids" || k === "category_ids")
    return v.map((i) => (l[{ bouquet_ids: "bouquets", server_ids: "servers", category_ids: "categories" }[k]] || []).find((x) => x.id === i)?.name || `#${i}`).join(", ") || "none";
  if (k === "allowed_formats") return v.map((x) => FORMATS.find((o) => o.value === x)?.label || x).join(", ");
  if (k === "expires_at") return fmt.expiry(v);
  const s = String(v).replace(/\n/g, " ⏎ ");
  return s.length > 44 ? `${s.slice(0, 43)}…` : s;
}

export function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}
