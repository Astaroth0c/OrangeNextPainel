-module(nexpanel_app).
-behaviour(application).
-export([start/2, stop/1]).

start(_Type, _Args) ->
    {ok, Sup} = nexpanel_sup:start_link(),
    %% the prod release runs in embedded mode and np_core (the prebuilt closed core) is not in the .app module list,
    %% so it is NOT auto-loaded on first call — load it explicitly before any np_core:* use, else every page 500s.
    _ = code:load_file(np_core),
    try np_core:boot() of
        ok -> ok;
        BErr -> logger:error("np_core: internal key not loaded: ~p", [BErr])
    catch BC:BR -> logger:error("np_core unavailable (the panel will not serve pages): ~p:~p", [BC, BR])
    end,
    %% hand the internal key to the local engine (so it need not read NP_INTERNAL_KEY from .env), now and every 10 s
    spawn(fun key_push_loop/0),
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

key_push_loop() ->
    case catch np_core:push_engine() of
        ok -> maybe_drop_env_key(), timer:sleep(10000);
        _  -> timer:sleep(2000)
    end,
    key_push_loop().

%% Once the core holds the internal key (sealed at rest) AND the local engine has received it over the loopback
%% control channel, the plaintext NP_INTERNAL_KEY in the shared env file is no longer needed on this (main) server:
%% ask the root helper (nexpanel-action) to remove the line. Idempotent and self-stopping (it checks the line is
%% still there). Remote cluster nodes are never touched here — the loopback push cannot reach them, so they keep
%% reading NP_INTERNAL_KEY from their own env.
maybe_drop_env_key() ->
    Sealed = os:getenv("NP_CORE_SEALED", "/var/lib/nexpanel/np_core.sealed"),
    case (catch np_core:has_key()) =:= true andalso filelib:is_regular(Sealed) andalso env_key_present() of
        true -> request_drop_env_key();
        false -> ok
    end.

env_key_present() ->
    case file:read_file("/etc/nexpanel/nexpanel.env") of
        {ok, B} -> re:run(B, <<"(^|\n)NP_INTERNAL_KEY=">>, [{capture, none}]) =:= match;
        _ -> false
    end.

request_drop_env_key() ->
    Dir = "/var/lib/nexpanel/action",
    case filelib:is_dir(Dir) andalso not filelib:is_regular(Dir ++ "/request") of
        true ->
            Tmp = Dir ++ "/request.tmp",
            _ = file:write_file(Tmp, [integer_to_binary(erlang:system_time(second)), " drop_internal_key\n"]),
            _ = file:rename(Tmp, Dir ++ "/request"),
            ok;
        false -> ok
    end.
