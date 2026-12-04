/* NexPanel Classic UI 1.0.0, a NexPanel module (module API 3: window.NexPanel.ui.layout / ui.streamStatus).
 * XUI-style look designed by Voxiatech (https://github.com/Voxiatech/nexpanel-classic-ui), rebuilt on the module API so it
 * stays after every panel update. Licence: GNU AGPL v3 (LICENSE). Turned off: the panel's own look is back at once. */
(function () {
  "use strict";
  var NP = window.NexPanel;
  if (!NP || !NP.api || NP.api < 3) return;
  var React = NP.React, h = React.createElement, useState = React.useState, useEffect = React.useEffect, useRef = React.useRef;
  var Link = NP.router.Link, I = NP.icons;

  var CSS = [
    ".npc-root{display:flex;flex-direction:column;height:100%;min-height:0}",
    ".npc-box{max-width:1700px;margin:0 auto;width:100%;box-sizing:border-box;padding:0 1.5rem}",
    ".npc-header{position:sticky;top:0;z-index:46;height:56px;flex-shrink:0;background:rgba(11,15,23,.92);backdrop-filter:blur(12px);border-bottom:1px solid rgba(255,255,255,.1)}",
    ".npc-head{display:flex;align-items:center;justify-content:space-between;gap:8px;height:100%}",
    ".npc-left,.npc-right{display:flex;align-items:center;gap:10px;min-width:0}",
    ".npc-logo{display:flex;align-items:center;gap:8px;min-width:0}",
    ".npc-logo img{width:28px;height:28px}",
    ".npc-logo span{font-family:'JetBrains Mono',monospace;font-weight:700;font-size:14px;color:#f1f5f9;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px}",
    ".npc-url{font-family:'JetBrains Mono',monospace;font-size:12px;color:#64748b;white-space:nowrap}",
    ".npc-ham{display:none;width:48px;height:48px;min-width:48px;align-items:center;justify-content:center;border-radius:6px;color:#f1f5f9}",
    ".npc-ham:hover{background:rgba(255,255,255,.1)}",
    ".npc-mobtools{display:none;align-items:center;gap:4px}",
    ".npc-nav{position:relative;z-index:45;flex-shrink:0;background:#080c13;border-bottom:1px solid rgba(255,255,255,.1)}",
    ".npc-navrow{display:flex;align-items:center;justify-content:space-between;gap:8px;height:42px}",
    ".npc-groups{display:flex;align-items:center;gap:2px;min-width:0}",
    ".npc-rel{position:relative}",
    ".npc-top{display:flex;align-items:center;gap:7px;height:32px;padding:0 12px;border-radius:6px;font-size:13px;font-weight:500;color:#cbd5e1;white-space:nowrap}",
    ".npc-groups>.npc-rel:first-child>.npc-top{padding-left:0}",
    ".npc-top:hover{background:rgba(255,255,255,.05)}",
    ".npc-top.npc-open{background:rgba(255,255,255,.06)}",
    ".npc-on{color:#93c5fd!important}",
    ".npc-ic{width:16px;height:16px;flex-shrink:0}",
    ".npc-caret{width:12px;height:12px;opacity:.7}",
    ".npc-pop{position:absolute;top:38px;left:0;min-width:230px;padding:6px;z-index:60;background:#080c13;border:1px solid rgba(255,255,255,.1);border-radius:8px;box-shadow:0 12px 32px rgba(0,0,0,.55)}",
    ".npc-pop-r{left:auto;right:0}",
    ".npc-side{top:-7px;left:100%;margin-left:-2px;min-width:210px}",
    ".npc-row{display:flex;align-items:center;gap:10px;height:32px;padding:0 10px;border-radius:6px;font-size:12.5px;white-space:nowrap;width:100%;text-align:left;color:#cbd5e1;box-sizing:border-box}",
    ".npc-row:hover{background:rgba(255,255,255,.05);color:#f1f5f9}",
    ".npc-small{height:30px;font-size:12px}",
    ".npc-grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}",
    ".npc-more{position:absolute;right:4px;top:0;height:32px;width:24px;display:flex;align-items:center;justify-content:center;color:#64748b}",
    ".npc-more:hover{color:#f1f5f9}",
    ".npc-logout:hover{color:#fda4af!important;background:rgba(244,63,94,.1)!important}",
    ".npc-tools{display:flex;align-items:center;gap:8px;flex-shrink:0;margin-left:auto}",
    ".npc-tools [data-testid=quick-tools-menu]{left:auto!important;right:0!important}",
    ".npc-main{flex:1;min-height:0;overflow-y:auto}",
    ".npc-page{padding-top:1.5rem;padding-bottom:1.5rem}",
    ".npc-mob{position:fixed;top:56px;left:0;right:0;z-index:45;max-height:calc(100vh - 56px);overflow-y:auto;background:#080c13;border-bottom:1px solid rgba(255,255,255,.1);box-shadow:0 16px 32px rgba(0,0,0,.45)}",
    ".npc-shade{position:fixed;top:56px;left:0;right:0;bottom:0;background:rgba(0,0,0,.55);z-index:44}",
    ".npc-mrow{display:flex;align-items:center;gap:12px;width:100%;text-align:left;border-bottom:1px solid rgba(255,255,255,.06);height:48px;padding:0 16px;font-size:14px;font-weight:500;color:#e2e8f0;box-sizing:border-box}",
    ".npc-mrow.npc-sub{height:42px;padding-left:44px;font-size:13px;color:#cbd5e1;border-bottom-color:rgba(255,255,255,.04)}",
    ".npc-msub{display:block;padding:8px 16px 8px 72px;color:#94a3b8;font-size:12.5px}",
    ".npc-mtoggle{height:42px;width:44px;display:flex;align-items:center;justify-content:center;color:#94a3b8;flex-shrink:0}",
    ".npc-chev{width:14px;height:14px;margin-left:auto;flex-shrink:0;transition:transform .15s}",
    ".npc-chev.npc-up{transform:rotate(180deg)}",
    "@media (max-width:1023px){.npc-nav,.npc-url{display:none}.npc-ham{display:inline-flex}.npc-mobtools{display:flex}.npc-box{padding:0 12px}",
    ".npc-right [data-testid=topbar-username],.npc-right [data-testid=topbar-group]{display:none}",
    ".npc-mobtools [data-testid=topbar-quick-tools-btn],.npc-mobtools [data-testid=topbar-mass-edit-link]{height:32px;width:32px;padding:0;justify-content:center;font-size:0;gap:0}",
    ".npc-page{padding:16px 12px}.npc-main table{display:block;overflow-x:auto}}",
    "@media (min-width:1024px){.npc-mob,.npc-shade{display:none}}",
  ].join("");

  var slug = function (s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); };
  var label = function (g) { return g === "Overview" ? "Dashboard" : g; };
  var actOf = function (loc) {
    return function (p) { return p === "#logout" ? false : p === "/" ? loc.pathname === "/" : loc.pathname === p || loc.pathname.indexOf(p + "/") === 0; };
  };

  // the panel's menu, then My Account / Log out
  function groupsOf(c) {
    var g = c.menu.filter(function (x) { return x[0] !== "Account"; });
    return g.concat([["Account", [["/account", "My Account", I.UserCircle], ["#logout", "Log out", I.LogOut]]]]);
  }

  // one closing rule for the open menus: page change, click outside, Escape
  function useClose(loc, ref, close) {
    useEffect(close, [loc.pathname, loc.search]); // eslint-disable-line
    useEffect(function () {
      var down = function (e) { if (ref.current && !ref.current.contains(e.target)) close(); };
      var key = function (e) { if (e.key === "Escape") close(); };
      document.addEventListener("mousedown", down);
      document.addEventListener("keydown", key);
      return function () { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
    }, []); // eslint-disable-line
  }

  function NavItem(p) {
    var it = p.it, path = it[0], lb = it[1], Ic = it[2] || I.Circle, subs = it[3] || [], has = subs.length > 0;
    if (path === "#logout") {
      return h("button", { type: "button", className: "npc-row npc-logout", "data-testid": "topnav-logout", onClick: p.ctx.logout, onMouseEnter: function () { p.setSub(null); } },
        h(Ic, { className: "npc-ic" }), lb);
    }
    return h("div", { className: "npc-rel", onMouseEnter: function () { p.setSub(has ? path : null); } },
      h(Link, { to: path, className: "npc-row" + (p.act(path) ? " npc-on" : ""), "data-testid": "topnav-item-" + slug(lb), style: has ? { paddingRight: 30 } : null },
        h(Ic, { className: "npc-ic" }), h("span", { className: "npc-grow" }, lb)),
      has ? h("button", { type: "button", className: "npc-more", "aria-label": "Show the options", "data-testid": "topnav-more-" + slug(lb),
        onClick: function () { p.setSub(p.sub === path ? null : path); } }, h(I.ChevronRight, { style: { width: 12, height: 12 } })) : null,
      has && p.sub === path ? h("div", { className: "npc-pop npc-side", "data-testid": "topnav-sub-" + slug(lb) },
        subs.map(function (s) { return h(Link, { key: s[1], to: s[1], className: "npc-row npc-small", "data-testid": "topnav-sublink-" + slug(s[0]) }, s[0]); })) : null);
  }

  function TopNav(p) {
    var c = p.ctx, act = actOf(c.location), ref = useRef(null);
    var o = useState(null), open = o[0], setOpen = o[1];
    var s = useState(null), sub = s[0], setSub = s[1];
    useClose(c.location, ref, function () { setOpen(null); setSub(null); });
    return h("nav", { className: "npc-nav", "data-testid": "topnav" },
      h("div", { ref: ref, className: "npc-box npc-navrow" },
        h("div", { className: "npc-groups" }, p.groups.map(function (g) {
          var name = g[0], items = g[1], Ic = (items[0] && items[0][2]) || I.Circle, isOpen = open === name, tid = slug(label(name));
          var on = items.some(function (it) { return act(it[0]); });
          return h("div", { key: name, className: "npc-rel" },
            h("button", { type: "button", "data-testid": "topnav-" + tid, "aria-expanded": isOpen, className: "npc-top" + (isOpen || on ? " npc-on" : "") + (isOpen ? " npc-open" : ""),
              onClick: function () { setOpen(isOpen ? null : name); setSub(null); },
              onMouseEnter: function () { if (open && open !== name) { setOpen(name); setSub(null); } } },
              h(Ic, { className: "npc-ic" }), label(name), h(I.ChevronDown, { className: "npc-caret" })),
            isOpen ? h("div", { className: "npc-pop" + (name === "Account" ? " npc-pop-r" : ""), "data-testid": "topnav-menu-" + tid },
              items.map(function (it) { return h(NavItem, { key: it[0], it: it, act: act, sub: sub, setSub: setSub, ctx: c }); })) : null);
        })),
        c.el.tools.length ? h("div", { className: "npc-tools", "data-testid": "topnav-tools" }, c.el.tools) : null));
  }

  function MobileMenu(p) {
    var c = p.ctx, act = actOf(c.location);
    var a = useState(null), sec = a[0], setSec = a[1];
    var b = useState(null), sub = b[0], setSub = b[1];
    useEffect(function () { setSec(null); setSub(null); }, [p.open]);
    if (!p.open) return null;
    var go = function (path) { if (path === "#logout") c.logout(); p.onClose(); };
    var color = function (path, base) { return { color: act(path) ? "#93c5fd" : base }; };
    var chev = function (up) { return h(I.ChevronDown, { className: "npc-chev" + (up ? " npc-up" : "") }); };
    return h("div", { "data-testid": "mobile-menu" },
      h("div", { className: "npc-shade", "data-testid": "mobile-menu-backdrop", onClick: p.onClose }),
      h("div", { className: "npc-mob" }, p.groups.map(function (g) {
        var name = g[0], items = g[1];
        if (name === "Overview") {
          return items.map(function (it) {
            var Ic = it[2] || I.Circle;
            return h(Link, { key: it[0], to: it[0], onClick: function () { go(it[0]); }, className: "npc-mrow", style: color(it[0], "#e2e8f0"), "data-testid": "mobile-link-" + slug(it[1]) }, h(Ic, { className: "npc-ic" }), it[1]);
          });
        }
        var Ic = (items[0] && items[0][2]) || I.Circle, open = sec === name;
        return h("div", { key: name },
          h("button", { type: "button", className: "npc-mrow", "aria-expanded": open, "data-testid": "mobile-sec-" + slug(label(name)),
            onClick: function () { setSec(open ? null : name); },
            style: { color: open || items.some(function (it) { return act(it[0]); }) ? "#93c5fd" : "#e2e8f0", background: open ? "rgba(255,255,255,.04)" : "transparent" } },
            h(Ic, { className: "npc-ic" }), label(name), chev(open)),
          open ? h("div", { "data-testid": "mobile-acc-" + slug(label(name)), style: { background: "rgba(0,0,0,.22)" } }, items.map(function (it) {
            var path = it[0], lb = it[1], I2 = it[2] || I.Circle, subs = it[3] || [], so = sub === path;
            if (path === "#logout") {
              return h("button", { key: path, type: "button", className: "npc-mrow npc-sub", style: { color: "#fda4af" }, onClick: function () { go(path); }, "data-testid": "mobile-logout" }, h(I2, { className: "npc-ic" }), lb);
            }
            var link = h(Link, { to: path, onClick: function () { go(path); }, className: "npc-mrow npc-sub", style: Object.assign({ flex: 1, borderBottom: 0 }, color(path, "#cbd5e1")), "data-testid": "mobile-link-" + slug(lb) }, h(I2, { className: "npc-ic" }), lb);
            if (!subs.length) return h("div", { key: path, style: { display: "flex", borderBottom: "1px solid rgba(255,255,255,.04)" } }, link);
            return h("div", { key: path },
              h("div", { style: { display: "flex", alignItems: "center", borderBottom: "1px solid rgba(255,255,255,.04)" } }, link,
                h("button", { type: "button", className: "npc-mtoggle", "aria-label": "Show the options", "data-testid": "mobile-subtoggle-" + slug(lb), onClick: function () { setSub(so ? null : path); } }, chev(so))),
              so ? h("div", { "data-testid": "mobile-sub-" + slug(lb), style: { background: "rgba(0,0,0,.18)", padding: "4px 0 8px" } }, subs.map(function (s) {
                return h(Link, { key: s[1], to: s[1], onClick: function () { go(s[1]); }, className: "npc-msub", "data-testid": "mobile-sublink-" + slug(s[0]) }, s[0]);
              })) : null);
          })) : null);
      })));
  }

  function Frame(p) {
    var c = p.ctx, loc = c.location;
    var m = useState(false), mob = m[0], setMob = m[1];
    useEffect(function () { setMob(false); }, [loc.pathname, loc.search]);
    var groups = groupsOf(c);
    return h("div", { className: "npc-root", "data-testid": "classic-ui" },
      h("style", null, CSS),
      h("header", { className: "npc-header", "data-testid": "topbar" },
        h("div", { className: "npc-box npc-head" },
          h("div", { className: "npc-left" },
            h(Link, { to: "/", className: "npc-logo", "data-testid": "topbar-logo" },
              h("img", { src: "/favicon.svg", alt: "" }), h("span", null, c.info.service_name || "NexPanel")),
            h("button", { type: "button", className: "npc-ham", "aria-expanded": mob, "aria-label": "Menu", "data-testid": "mobile-menu-btn", onClick: function () { setMob(!mob); } },
              h(mob ? I.X : I.Menu, { style: { width: 26, height: 26 } })),
            h("span", { className: "npc-url" }, c.user.public_url || c.info.public_url), c.el.headerLeft),
          h("div", { className: "npc-right" }, c.el.headerRight, c.el.tools.length ? h("div", { className: "npc-mobtools", "data-testid": "topbar-mobile-actions" }, c.el.tools) : null, c.el.right))),
      h(TopNav, { ctx: c, groups: groups }),
      h(MobileMenu, { ctx: c, groups: groups, open: mob, onClose: function () { setMob(false); } }),
      c.el.banners,
      h("main", { className: "npc-main" }, h("div", { className: "npc-box npc-page" }, c.el.pageTop, c.outlet, c.el.pageBottom), c.el.footer));
  }

  NP.ui.layout(function (ctx) { return h(Frame, { ctx: ctx }); });

  // Live Streams > Status: the online time (02h 31m 42s) in the colour of the panel's Online level, "!" with restarts /
  // failed attempts, a click opens the restart history; anything else is the panel's own badge
  var COLORS = ["#16a34a", "#d97706", "#dc2626"];
  var two = function (n) { return String(n).padStart(2, "0"); };
  NP.ui.streamStatus(function (x) {
    var r = x.row;
    if (x.value !== "online") return x.own;
    var u = Math.max(0, Math.floor((r._st && r._st.uptime) || 0));
    var tx = two(Math.floor(u / 3600)) + "h " + two(Math.floor((u % 3600) / 60)) + "m " + two(u % 60) + "s";
    var bad = !!(r.restarts || r.failures);
    return h("button", { type: "button", onClick: function () { x.onOpen(r); }, "data-level": x.level, "data-testid": "stream-status-btn-" + r.id,
      title: "Online for " + tx + ". Last " + (r.online_hours || 3) + " h: " + (r.recent_restarts || 0) + " restarts, " + (r.recent_failures || 0) +
        " failed connection attempts (" + (r.restarts || 0) + " and " + (r.failures || 0) + " over the Restarts window). Click for the restart history",
      style: { display: "inline-flex", alignItems: "stretch", overflow: "hidden", borderRadius: 4, fontFamily: "JetBrains Mono,monospace", fontSize: 11, fontWeight: 600, color: "#fff", lineHeight: 1.2 } },
      bad ? h("span", { "data-testid": "stream-restarts-flag-" + r.id, style: { background: "#f97316", padding: "3px 7px", display: "flex", alignItems: "center" } }, "!") : null,
      h("span", { "data-testid": "stream-status-" + r.id, style: { background: COLORS[x.level] || COLORS[0], padding: "3px 8px", whiteSpace: "nowrap" } }, tx));
  });
})();
