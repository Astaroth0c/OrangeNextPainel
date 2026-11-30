import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Save, KeyRound, SlidersHorizontal, Link2, Radio, ShieldCheck, Users, Plug, ScrollText, Ban, Trash2, RefreshCw, Gauge, Tv2, Film, Upload, RotateCcw, Repeat2 } from "lucide-react";
import { api, auth, fmt } from "../api";
import { useAuth } from "../App";
import { FormFields } from "../Resource";
import { Button, Card, Field, IconBtn, Input, PageHead, Tabs, Toggle, useToast } from "../ui";
import { FORMATS } from "./Business";

const T = (key, label, hint) => ({ key, label, hint, type: "toggle" });
const N = (key, label, hint) => ({ key, label, hint, type: "number" });

/* tab -> [subcategory, fields][] */
const SECTIONS = {
  general: ["General", SlidersHorizontal, [
    ["Identity", [
      { key: "service_name", label: "Service name" },
      { key: "timezone", label: "Timezone", hint: "e.g. America/Toronto — shown to apps and used for the guide" },
    ]],
    ["Announcements", [
      { key: "message_of_day", label: "Message for resellers", type: "textarea", hint: "Shown at the top of every reseller dashboard. Leave empty to hide." },
    ]],
    ["Maintenance", [
      T("maintenance_mode", "Maintenance mode", "Resellers cannot log in or use the panel. Admins and viewers are not affected."),
      { key: "maintenance_message", label: "Message shown to resellers" },
    ]],
  ]],
  playlists: ["Playlists & API", Link2, [
    ["Addresses & protocol", [
      { key: "public_host", label: "Public host", hint: "Domain or IP written in playlists. Empty = the address used by the app. Ports: Servers > Edit server." },
      T("keep_protocol", "Keep protocol", "Apps connected over HTTPS get HTTPS links, apps on HTTP get HTTP links. Off: always HTTP."),
    ]],
    ["Xtream API & playlists", [
      { key: "api_container", label: "Default live output", type: "select", stringValue: true, placeholder: undefined, options: [{ value: "ts", label: "MPEG-TS (.ts)" }, { value: "m3u8", label: "HLS (.m3u8)" }], hint: "Used by get.php when the app does not ask for a format" },
      { key: "channel_order", label: "Channel order in apps", type: "select", stringValue: true, noEmpty: true, options: [{ value: "manual", label: "Category order, then channel order" }, { value: "bouquet", label: "Bouquet order (line's bouquets, then order inside each bouquet)" }], hint: "Like XUI: bouquet order follows the order set on each line/package and in Bouquets > Channel order" },
      T("disable_player_api", "Disable player API", "Blocks Xtream apps (TiviMate, Smarters…). Streams keep working."),
      T("disable_playlist", "Disable M3U download", "Blocks get.php playlists"),
      T("disable_xmltv", "Disable XMLTV guide", "Blocks xmltv.php"),
    ]],
    ["Movies (VOD)", [
      T("movie_year_append", "Add the year to movie names", "\"Dune\" becomes \"Dune (2021)\" in apps"),
      T("vod_sort_newest", "Newest movies first", "Off: alphabetical order"),
    ]],
  ]],
  performance: ["Performance", Gauge, [
    ["Redis (Valkey)", [
      T("redis_enabled", "Use Redis", "On (recommended): live connections, sessions and anti-flood counters are kept in memory. Off: they are stored in PostgreSQL instead (slower, like XUI without Redis). Switching moves everything over: nobody is disconnected or logged out."),
    ]],
    ["Catalogue cache", [
      T("cache_enabled", "Catalogue cache", "Channel/movie/series lists, playlists and guide are kept ready and refreshed instantly after every change. Works with or without Redis (in Redis when it is on, otherwise in the panel's own memory). Off: every app request reads the database."),
      N("cache_ttl_s", "Cache lifetime (seconds)", "Safety refresh; changes made in the panel apply immediately anyway"),
      { key: "cache_flush", label: "Clear cache", type: "custom", render: () => <FlushCache /> },
    ]],
  ]],
  streaming: ["Streaming", Radio, [
    ["Delivery", [
      T("disable_ts", "Disable MPEG-TS output", "Live channels only in HLS"),
      T("disable_hls", "Disable HLS output", "Live channels only in MPEG-TS"),
      N("client_prebuffer_s", "Prebuffer (seconds)", "Video already buffered sent to a new viewer so the channel starts instantly. 0 = start at the latest keyframe."),
      N("hls_segment_s", "HLS segment length (seconds)"),
      N("hls_list_size", "HLS playlist size (segments)", "3 to 30"),
    ]],
    ["On-demand channels", [
      N("idle_timeout_s", "Go offline after (seconds without viewers)"),
      N("on_demand_wait_s", "Max wait for the source to start (seconds)", "The viewer gets an error after this delay if the source does not answer"),
    ]],
    ["Source monitoring & reconnection", [
      N("stall_timeout_s", "Source stall timeout (seconds)", "No data for this long = source considered down"),
      N("reconnect_attempts", "Retries per source before the next source", "Like XUI: attempts on one source before switching to the next one"),
      N("reconnect_delay_s", "Delay between retries (seconds)", "Wait between two attempts while the sources are being tried"),
      N("down_retry_s", "Retry a down channel every (seconds)", "Once every source failed, the channel tries again at this pace. 0 = same as the delay between retries. A viewer arriving always triggers a new attempt at once."),
      T("fast_reconnect", "Instant reconnect after a drop", "A source that played and dropped is asked again at once (viewers keep their connection). Off: the normal delay applies."),
      T("priority_backup", "Return to source 1", "While a backup source plays, source 1 is checked regularly and used again once it works"),
      N("primary_check_s", "Check source 1 every (seconds)", "How often source 1 is tested while a backup plays (10 minimum)"),
      { key: "default_user_agent", label: "Default source user agent" },
    ]],
    ["Timeshift (catch-up)", [
      N("archive_stop_disk_pct", "Stop recording when the disk is full at (%)", "Recording stops and you are warned on the dashboard and in the channel logs; it starts again by itself once space is freed. Recordings older than each channel's duration are deleted automatically."),
    ]],
    ["Viewer sessions", [
      N("user_auto_kick_hours", "Disconnect viewers after (hours)", "Closes connections older than this. Apps reconnect by themselves. 0 = never."),
    ]],
  ]],
  security: ["Security", ShieldCheck, [
    ["Line access", [
      T("case_sensitive_line", "Case-sensitive usernames", "Off: \"John\" and \"john\" are the same line"),
      T("disallow_empty_user_agents", "Block empty user agents", "Refuse players that do not identify themselves"),
      T("disallow_2nd_ip_con", "One IP per line at a time", "A line already playing from one IP cannot be used from another IP at the same time"),
    ]],
    ["Flood protection", [
      N("auth_flood_limit", "Failed logins before blocking an IP", "Wrong username/password on apps and streams. 0 = off."),
      N("auth_flood_seconds", "…within (seconds)"),
      N("ban_minutes", "Block duration (minutes)"),
      N("flood_limit", "Max requests per IP", "On stream and API URLs (not HLS segments). 0 = off."),
      N("flood_seconds", "…per (seconds)"),
      { key: "flood_ips_exclude", label: "Never block these IPs", type: "textarea", hint: "One IP or CIDR per line" },
    ]],
    ["Resale alerts", [
      T("resale_alerts", "Watch for resold lines", "Alert when a line plays from too many IPs or countries. Alerts only — nothing is blocked."),
      N("resale_window_min", "Time window (minutes)"),
      N("resale_extra_ips", "Extra IPs allowed", "Above the line's max connections within the window"),
      N("resale_max_countries", "Countries allowed", "Different countries within the window before an alert"),
    ]],
    ["Admin panel access", [
      { key: "allowed_ips_admin", label: "Allowed admin IPs", type: "textarea", hint: "One IP or CIDR per line. Empty = any IP. Make sure your own IP is in the list before saving." },
    ]],
  ]],
  lines: ["Lines & Resellers", Users, [
    ["New lines", [
      N("new_line_max_connections", "Default max connections"),
      { key: "new_line_formats", label: "Default allowed formats", type: "multiselect", options: FORMATS },
    ]],
    ["Trials", [
      T("disable_trial", "Disable trials", "Resellers cannot create trial lines"),
    ]],
    ["Refunds", [
      N("refund_days", "Refund window (days)", "Refund & delete gives credits back only within this many days of the purchase"),
    ]],
    ["Movies & series", [
      N("max_vod_conns", "Movies or episodes at the same time per line", "0 = no limit other than the line's max connections (XC VM: max simultaneous downloads)"),
    ]],
  ]],
  restreamers: ["Restreamers", Repeat2, [
    ["Restreamer lines", [
      T("restreamer_no_resale", "Not watched for resold lines", "Restreamer lines never raise a resold-line alert"),
      T("restreamer_no_kick", "Never disconnected automatically", "The automatic disconnection after X hours does not apply to them"),
      T("restreamer_multi_ip", "Several IPs at the same time", "\"One IP per line at a time\" does not apply to them"),
      T("restreamer_no_flood", "No anti-flood limit", "They can open many channels at once from the same IP"),
      T("restreamer_own_prebuffer", "Own prebuffer", "Restreamers get the prebuffer below instead of the viewers' one"),
      N("restreamer_prebuffer_s", "Restreamer prebuffer (seconds)", "Used when Own prebuffer is on. 0 = start at the latest keyframe."),
      T("disable_ts_allow_restream", "MPEG-TS stays on for restreamers", "When \"Disable MPEG-TS\" is on, restreamer lines can still use it"),
      T("disable_hls_allow_restream", "HLS stays on for restreamers", "When \"Disable HLS\" is on, restreamer lines can still use it"),
      T("disable_playlist_restreamer", "No M3U download for restreamers", "Restreamer lines cannot download get.php playlists"),
      T("disable_xmltv_restreamer", "No XMLTV guide for restreamers", "Restreamer lines cannot download xmltv.php"),
      T("restreamer_bypass_proxy", "Restreamers skip the protection proxies", "They connect straight to the server instead of being sent to one of its proxies"),
    ]],
    ["Hidden restreamers", [
      T("detect_restream", "Detect hidden restreamers", "A normal line watched from an IP that runs a streaming server (Xtream / XUI / XC VM panel, Flussonic, Wowza...) raises an alert in Business > Resale Alerts. Each IP is checked once a day."),
      T("restream_deny", "Refuse hidden restreamers", "Their connections are closed and refused for 24 h. Restreamer lines are never checked."),
      T("detect_restream_disable_line", "Disable the line", "The line is disabled when it is caught"),
      T("detect_restream_block_ip", "Block the IP", "The IP is added to System > Blocks"),
      { key: "detect_restream_ports", label: "Ports checked", hint: "Comma-separated. The IP is asked for the Xtream API on each port (2.5 s max)." },
    ]],
  ]],
  integrations: ["Integrations", Plug, [
    ["Cloudflare", [
      T("cloudflare", "Panel is behind Cloudflare", "Use the real viewer IP sent by Cloudflare (CF-Connecting-IP). Only trusted when the request really comes from Cloudflare."),
    ]],
    ["TMDB (movie & series info)", [
      { key: "tmdb_api_key", label: "TMDB API key", hint: "API key (v3) or read access token from themoviedb.org > Settings > API. Enables the TMDB search in Movies and Series." },
      { key: "tmdb_language", label: "Language", hint: "e.g. en-US, fr-CA" },
    ]],
    ["TV guide", [
      N("epg_update_hour", "Daily guide update hour (0-23)"),
    ]],
    ["Watch folders", [
      N("watch_max_items", "Files added per folder per scan", "0 = every new file at once. The others are added at the next scans."),
    ]],
  ]],
  devices: ["MAG & Enigma2", Tv2, [
    ["MAG / Ministra portal", [
      T("disable_ministra", "Disable the MAG portal", "MAG boxes can no longer log in"),
      { key: "mag_message", label: "Message on MAG boxes", type: "textarea", hint: "Shown once on the box after login. Leave empty to hide." },
    ]],
    ["Enigma2", [
      T("disable_enigma2", "Disable Enigma2 access", "Enigma2 boxes can no longer load the channel list"),
    ]],
  ]],
  videos: ["Status videos", Film, [
    ["Subscription expiring soon", [
      N("expiring_video_days", "Show it during the last (days)", "Played once a day on the first channel opened in MPEG-TS, then the channel plays. Never for trials and restreamers. 0 = never."),
    ]],
  ]],
  logs: ["Logs", ScrollText, [
    ["Retention", [
      N("keep_activity_days", "Keep activity logs (days)"),
      N("keep_stream_logs_days", "Keep stream logs (days)"),
      T("save_closed_connections", "Save connection history", "Each finished connection is kept in Logs > Connection history"),
      N("keep_connections_days", "Keep connection history (days)"),
    ]],
  ]],
};

function FlushCache() {
  const toast = useToast();
  const flush = async () => { try { await api("/admin/cache/flush", { method: "POST" }); toast("Cache cleared"); } catch (e) { toast(e.message, "err"); } };
  return <Button onClick={flush} icon={RefreshCw} data-testid="cache-flush-btn">Clear cache now</Button>;
}

function PasswordCard() {
  const toast = useToast();
  const [f, setF] = useState({ current: "", new: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (f.new !== f.confirm) return toast("The new passwords do not match", "err");
    setBusy(true);
    try { await api("/auth/password", { method: "POST", body: { current: f.current, new: f.new } }); toast("Password changed"); setF({ current: "", new: "", confirm: "" }); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Card className="p-5 space-y-4" data-testid="password-card">
      <h2 className="font-mono text-sm font-semibold flex items-center gap-2"><KeyRound className="w-4 h-4 text-amber-300" />Change my password</h2>
      <div className="grid sm:grid-cols-3 gap-3">
        <Field label="Current password"><Input type="password" data-testid="pw-current-input" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
        <Field label="New password"><Input type="password" data-testid="pw-new-input" value={f.new} onChange={(e) => setF({ ...f, new: e.target.value })} /></Field>
        <Field label="Confirm"><Input type="password" data-testid="pw-confirm-input" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
      </div>
      <div className="flex justify-end"><Button variant="primary" loading={busy} onClick={save} data-testid="pw-save-btn">Update password</Button></div>
    </Card>
  );
}

export { PasswordCard };

function BlockedIps() {
  const toast = useToast();
  const [rows, setRows] = useState([]);
  const load = () => api("/admin/bans").then(setRows).catch(() => {});
  useEffect(() => { load(); }, []);
  const unban = async (ip) => { try { await api(`/admin/bans/${encodeURIComponent(ip)}`, { method: "DELETE" }); toast(`${ip} unblocked`); load(); } catch (e) { toast(e.message, "err"); } };
  return (
    <Card className="p-5 space-y-3" data-testid="blocked-ips-card">
      <div className="flex items-center justify-between">
        <h2 className="font-mono text-sm font-semibold flex items-center gap-2"><Ban className="w-4 h-4 text-rose-300" />Blocked IPs</h2>
        <IconBtn icon={RefreshCw} title="Refresh" onClick={load} data-testid="blocked-ips-refresh-btn" />
      </div>
      {rows.length === 0 ? <p className="text-[11px] text-slate-500" data-testid="blocked-ips-empty">No IP is blocked right now.</p> : (
        <div className="divide-y divide-white/5">
          {rows.map((r) => (
            <div key={r.ip} className="flex items-center justify-between py-1.5" data-testid={`blocked-ip-${r.ip}`}>
              <span className="font-mono text-xs">{r.ip}</span>
              <span className="flex items-center gap-3"><span className="font-mono text-[11px] text-slate-500">{fmt.dur(r.ttl)} left</span>
                <IconBtn icon={Trash2} tone="danger" title="Unblock" onClick={() => unban(r.ip)} data-testid={`unban-${r.ip}`} /></span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

const VIDEO_KINDS = [["offline", "Channel offline", "Shown when a channel cannot be played"], ["banned", "Line disabled or banned", "Shown to disabled or banned lines"],
  ["expired", "Subscription expired", "Shown when the line has expired"], ["expiring", "Subscription expiring soon", "Played once a day during the last days of the subscription"], ["connections", "Too many connections", "Shown when all the line's connections are in use"]];

function StatusVideos({ v, setV }) {
  const toast = useToast();
  const [list, setList] = useState([]);
  const [busy, setBusy] = useState("");
  const load = () => api("/admin/videos").then(setList).catch((e) => toast(e.message, "err"));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const on = v.status_videos || {};
  const upload = async (k, file) => {
    if (!file) return;
    setBusy(k);
    try {
      const CH = 4 * 1024 * 1024;
      for (let off = 0; off < file.size || off === 0; off += CH) {
        const done = off + CH >= file.size ? 1 : 0;
        const res = await fetch(`/api/admin/videos/${k}?offset=${off}&done=${done}`, { method: "POST", headers: { Authorization: "Bearer " + auth.token, "Content-Type": "application/octet-stream" }, body: file.slice(off, off + CH) });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Upload failed");
        if (done) break;
      }
      toast("Video replaced — streaming servers pick it up within a minute");
      load();
    } catch (e) { toast(e.message, "err"); }
    setBusy("");
  };
  const reset = async (k) => {
    try { await api(`/admin/videos/${k}`, { method: "DELETE" }); toast("Back to the NexPanel video"); load(); } catch (e) { toast(e.message, "err"); }
  };
  return (
    <Card className="p-5 space-y-4" data-testid="status-videos-card">
      <div>
        <h2 className="font-mono text-sm font-semibold">Status videos</h2>
        <p className="text-xs text-slate-400 mt-1">Played instead of an error. Replace with your own MPEG-TS (.ts) file, max 50 MB, 10–30 seconds recommended. Save settings after changing a switch.</p>
      </div>
      {VIDEO_KINDS.map(([k, label, hint]) => {
        const it = list.find((x) => x.kind === k) || {};
        return (
          <div key={k} className="flex flex-wrap items-center gap-3 py-3 border-t border-white/5" data-testid={`status-video-${k}`}>
            <Toggle checked={on[k] !== false} onChange={(x) => setV({ ...v, status_videos: { ...on, [k]: x } })} testid={`status-video-toggle-${k}`} />
            <div className="min-w-[220px]"><div className="text-sm">{label}</div><div className="text-[11px] text-slate-500">{hint}</div></div>
            <span className="text-[11px] font-mono text-slate-400" data-testid={`status-video-source-${k}`}>{it.custom ? `Your video · ${fmt.bytes(it.size)}` : "NexPanel video"}</span>
            <div className="ml-auto flex gap-2">
              <label className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-xs bg-slate-800 hover:bg-slate-700 cursor-pointer" data-testid={`status-video-upload-${k}`}>
                <Upload className="w-3.5 h-3.5" />{busy === k ? "Uploading…" : "Replace"}
                <input type="file" accept=".ts,video/mp2t" className="hidden" disabled={!!busy} onChange={(e) => { upload(k, e.target.files[0]); e.target.value = ""; }} data-testid={`status-video-file-${k}`} />
              </label>
              {it.custom && <IconBtn icon={RotateCcw} title="Use the NexPanel video" onClick={() => reset(k)} data-testid={`status-video-reset-${k}`} />}
            </div>
          </div>
        );
      })}
    </Card>
  );
}

export default function SettingsPage() {
  const toast = useToast();
  const { info } = useAuth();
  const [sp, setSp] = useSearchParams();
  const tab = SECTIONS[sp.get("tab")] ? sp.get("tab") : "general";
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api("/admin/settings").then(setV).catch((e) => toast(e.message, "err")); }, [toast]);
  const save = async () => {
    setBusy(true);
    try { setV(await api("/admin/settings", { method: "PUT", body: v })); toast("Settings saved"); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  const [, , groups] = SECTIONS[tab];
  return (
    <div className="space-y-4 rise" data-testid="settings-page">
      <PageHead title="Settings" sub={`Applied immediately to the panel and every streaming server · v${info.version || ""}`}>
        <Button variant="primary" icon={Save} loading={busy} onClick={save} disabled={!v} data-testid="settings-save-btn">Save settings</Button>
      </PageHead>
      <Card className="p-2"><Tabs testid="settings-tab" value={tab} onChange={(k) => setSp({ tab: k })} tabs={Object.entries(SECTIONS).map(([k, [l, I]]) => [k, l, I])} /></Card>
      {v && groups.map(([g, fields]) => (
        <Card key={g} className="p-5 space-y-4" data-testid={`settings-group-${g.toLowerCase().replace(/[^a-z]+/g, "-")}`}>
          <h2 className="font-mono text-sm font-semibold">{g}</h2>
          <FormFields fields={fields} value={v} set={(k, x) => setV({ ...v, [k]: x })} />
        </Card>
      ))}
      {tab === "security" && <><BlockedIps /><PasswordCard /></>}
      {tab === "videos" && v && <StatusVideos v={v} setV={setV} />}
    </div>
  );
}
