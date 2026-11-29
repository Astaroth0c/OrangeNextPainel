-module(nexpanel_app).
-behaviour(application).
-export([start/2, stop/1]).

start(_Type, _Args) ->
    {ok, Sup} = nexpanel_sup:start_link(),
    Web = np_util:env("NP_WEB_DIR"),
    Dispatch = cowboy_router:compile([{'_', [
        {"/assets/[...]", cowboy_static, {dir, Web ++ "/assets", [{mimetypes, cow_mimetypes, all}]}},
        {"/favicon.svg", cowboy_static, {file, Web ++ "/favicon.svg", [{mimetypes, cow_mimetypes, all}]}},
        {"/internal/ws", np_ws, []},
        {"/c/portal.php", np_http, []},
        {"/stalker_portal/c/portal.php", np_http, []},
        {"/c", cowboy_static, {file, "/opt/nexpanel/ministra/index.html", [{mimetypes, cow_mimetypes, all}]}},
        {"/c/", cowboy_static, {file, "/opt/nexpanel/ministra/index.html", [{mimetypes, cow_mimetypes, all}]}},
        {"/c/[...]", cowboy_static, {dir, "/opt/nexpanel/ministra", [{mimetypes, cow_mimetypes, all}]}},
        {"/stalker_portal/c/[...]", cowboy_static, {dir, "/opt/nexpanel/ministra", [{mimetypes, cow_mimetypes, all}]}},
        {"/[...]", np_http, []}
    ]}]),
    Port = list_to_integer(np_util:env("NP_HTTP_PORT")),
    {ok, _} = cowboy:start_clear(np_http_listener,
        #{socket_opts => [{ip, {127, 0, 0, 1}}, {port, Port}], num_acceptors => 32, max_connections => 20000},
        #{env => #{dispatch => Dispatch}, idle_timeout => 120000, request_timeout => 60000}),
    logger:info("nexpanel listening on 127.0.0.1:~p", [Port]),
    {ok, Sup}.

stop(_) -> ok.
