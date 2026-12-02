import { LayoutDashboard, Radio, Film, Clapperboard, FolderTree, Layers, CalendarClock, Users, Store, Package, Activity, ScrollText,
  Settings, Server, FolderSearch, Bot, Building2, UsersRound, UserCog, KeyRound, Disc, DatabaseZap, Archive, LifeBuoy, Ban, AlertTriangle, Tv2, ShieldCheck, ShieldAlert, CircleArrowUp, Zap, ListChecks } from "lucide-react";

export const can = (user, k) => { const p = user?.permissions || []; return p.includes("*") || p.includes(k); };
export const pageOk = (user, pg) => (pg.any || [pg.key]).some((k) => can(user, k));

// one entry per admin page = one permission (any: page also shown with one of these permissions) in admin groups (same keys as the API)
export const ADMIN_PAGES = [
  { key: "dashboard", path: "/", label: "Dashboard", icon: LayoutDashboard, group: "Overview" },
  { key: "connections", path: "/connections", label: "Live Connections", icon: Activity, group: "Overview" },
  { key: "streams", path: "/streams", label: "Live Streams", icon: Radio, group: "Content" },
  { key: "movies", path: "/movies", label: "Movies", icon: Film, group: "Content" },
  { key: "series", path: "/series", label: "Series", icon: Clapperboard, group: "Content" },
  { key: "categories", path: "/categories", label: "Categories", icon: FolderTree, group: "Content" },
  { key: "bouquets", path: "/bouquets", label: "Bouquets", icon: Layers, group: "Content" },
  { key: "epg", path: "/epg", label: "TV Guide (EPG)", icon: CalendarClock, group: "Content" },
  { key: "recordings", path: "/recordings", label: "Recordings", icon: Disc, group: "Content" },
  { key: "watch_folders", path: "/watch-folders", label: "Watch Folders", icon: FolderSearch, group: "Content" },
  { key: "providers", path: "/providers", label: "Providers", icon: Building2, group: "Content" },
  { key: "lines", path: "/lines", label: "Lines", icon: Users, group: "Business" },
  { key: "resellers", path: "/resellers", label: "Resellers", icon: Store, group: "Business" },
  { key: "packages", path: "/packages", label: "Packages", icon: Package, group: "Business" },
  { key: "devices", path: "/devices", label: "MAG & Enigma2", icon: Tv2, group: "Business" },
  { key: "tickets", path: "/tickets", label: "Tickets", icon: LifeBuoy, group: "Business" },
  { key: "alerts", path: "/alerts", label: "Resale Alerts", icon: AlertTriangle, group: "Business" },
  { key: "groups", path: "/groups", label: "Groups", icon: UsersRound, group: "Access" },
  { key: "admins", path: "/admins", label: "Administrators", icon: UserCog, group: "Access" },
  { key: "access_codes", path: "/access-codes", label: "Access Codes", icon: KeyRound, group: "Access" },
  { key: "servers", path: "/servers", label: "Servers", icon: Server, group: "System" },
  { key: "proxies", any: ["proxies", "servers"], path: "/proxies", label: "Proxies", icon: ShieldCheck, group: "System" },
  { key: "security", path: "/security", label: "Security Center", icon: ShieldAlert, group: "System" },
  { key: "blocks", path: "/blocks", label: "Blocks", icon: Ban, group: "System" },
  { key: "logs", path: "/logs", label: "Logs", icon: ScrollText, group: "System" },
  { key: "backups", path: "/backups", label: "Backups", icon: Archive, group: "System" },
  { key: "import", path: "/import", label: "Import a panel", icon: DatabaseZap, group: "System" },
  { key: "settings", path: "/settings", label: "Settings", icon: Settings, group: "System" },
  { key: "updates", path: "/updates", label: "Updates", icon: CircleArrowUp, group: "System" },
  { key: "telegram", path: "/telegram", label: "Telegram Bot", icon: Bot, group: "System" },
  // top bar menus (not in the sidebar)
  { key: "quick_tools", label: "Quick Tools", icon: Zap, group: "Tools", top: true },
  { key: "mass_edit", path: "/mass-edit", label: "Mass Edit", icon: ListChecks, group: "Tools", top: true },
];

export const RESELLER_PERMS = [
  ["create_subresellers", "Create sub-resellers", "Can create sub-resellers in the groups chosen below and give them credits"],
  ["delete_lines", "Delete lines", "Otherwise lines can only be disabled"],
  ["view_connections", "See who is watching", "Live connections of their own lines"],
  ["view_history", "See connection history", "Past sessions of their own lines (Activity > Connections)"],
  ["view_content", "See the content", "Channels, movies and series of the packages they sell"],
  ["change_usernames", "Change line usernames", ""],
  ["change_passwords", "Change line passwords", ""],
  ["line_restrictions", "Lock lines", "Lock a line to an IP address or an app (user agent)"],
  ["edit_bouquets", "Choose bouquets per line", "Keep part of the package's bouquets and set their order"],
];
