-module(np_secaudit).
-export([get/1]).

%% Security center > Checkup: looks for weak spots on the panel and on every server and only reports them (nothing is changed)

-define(PORTS, [{5432, <<"PostgreSQL database">>}, {6379, <<"Valkey / Redis">>}, {6390, <<"Valkey / Redis">>}, {3306, <<"MySQL / MariaDB database">>},
                {27017, <<"MongoDB database">>}, {4369, <<"Erlang node port (epmd)">>}, {25500, <<"panel internal port">>},
                {25501, <<"engine control port">>}, {25599, <<"engine control port">>}]).
-define(WEAK, [<<"admin">>, <<"admin123">>, <<"administrator">>, <<"password">>, <<"123456">>, <<"12345678">>, <<"123456789">>,
               <<"nexpanel">>, <<"changeme">>, <<"qwerty">>]).
-define(RISKY, "(^|/)(\\.env|\\.git|\\.svn|\\.htpasswd|id_rsa|id_ed25519|shadow|passwd)$|\\.(sql|sql\\.gz|bak|old|orig|swp|zip|tar|tgz|gz|7z|rar|key|pem|p12|pfx|crt|log|conf|ini|env|db|sqlite|dump)$").

get(Force) ->
    Now = erlang:system_time(second),
    case np_cache:lget(np_sec_audit) of
        {T, R} when not Force, T > Now - 3600 -> R;
        _ -> np_cache:lput(np_sec_audit, {Now, run(Now)}), element(2, np_cache:lget(np_sec_audit))
    end.

run(Now) ->
    Srv = [S || S = #{<<"enabled">> := true, <<"ip">> := Ip} <- np_cluster:servers(), is_binary(Ip), Ip =/= <<>>, online(S)],
    F = lists:append([settings(), keys(), https(), static_files(), admins() | pmap(fun(S) -> server(S, Srv) end, Srv)]),
    Rank = fun(#{<<"level">> := L}) -> length(lists:takewhile(fun(X) -> X =/= L end, [<<"high">>, <<"medium">>, <<"low">>, <<"ok">>])) end,
    #{<<"checked_at">> => list_to_binary(calendar:system_time_to_rfc3339(Now, [{offset, "Z"}])),
      <<"findings">> => lists:sort(fun(A, B) -> Rank(A) =< Rank(B) end, F)}.

f(Level, Id, Title, Detail) -> f(Level, Id, Title, Detail, <<>>).
f(Level, Id, Title, Detail, Server) ->
    #{<<"level">> => Level, <<"id">> => Id, <<"title">> => iolist_to_binary(Title), <<"detail">> => iolist_to_binary(Detail), <<"server">> => Server}.

online(#{<<"id">> := 1}) -> true;
online(#{<<"id">> := I}) -> case catch np_cluster:node_stats(I) of undefined -> false; {'EXIT', _} -> false; _ -> true end.

pmap(F, L) ->
    Self = self(),
    Refs = [begin R = make_ref(), spawn(fun() -> Self ! {R, try F(X) catch C:E:St -> logger:warning("security checkup: ~p:~p ~p", [C, E, St]), [] end} end), R end || X <- L],
    [case (receive {R, Res} -> Res after 30000 -> timeout end) of Out when is_list(Out) -> Out; _ -> [] end || R <- Refs].

settings() ->
    Off = [N || {K, N} <- [{<<"waf_sqli">>, "SQL injection"}, {<<"waf_xss">>, "script injection"}, {<<"waf_traversal">>, "file access"},
                           {<<"waf_cmd">>, "command injection"}, {<<"waf_scanners">>, "attack tools"}, {<<"waf_probes">>, "secret file probes"}],
                not np_util:sb(K)],
    Waf = case {np_util:sb(<<"waf_enabled">>), np_util:ss(<<"waf_mode">>), Off} of
              {false, _, _} -> f(<<"high">>, <<"waf_off">>, "Attack protection is off",
                                 "Injections, secret file probes and attack tools reach the panel and the API unfiltered. Turn it on in Protection below.");
              {_, <<"log">>, _} -> f(<<"medium">>, <<"waf_log">>, "Attack protection only writes attacks down",
                                     "Nothing is blocked. Choose \"Block it and ban the IP\" in Protection below.");
              {_, _, [_ | _]} -> f(<<"medium">>, <<"waf_rules">>, "Some attack checks are off", ["Off: ", lists:join(", ", Off), "."]);
              _ -> f(<<"ok">>, <<"waf">>, "Attack protection blocks and bans attackers", "")
          end,
    Flood = case np_util:si(<<"auth_flood_limit">>, 0) > 0 of
                true -> f(<<"ok">>, <<"auth_flood">>, "Wrong app logins are limited", "");
                false -> f(<<"medium">>, <<"auth_flood">>, "Wrong app logins are not limited",
                           "Line usernames and passwords can be guessed without limit. Set a limit in Settings > Security.")
            end,
    AdminIps = case np_util:ss(<<"allowed_ips_admin">>) of
                   <<>> -> f(<<"low">>, <<"admin_ips">>, "The admin pages accept every IP",
                             "Optional: list your own IPs in Settings > Security > Allowed admin IPs so a stolen password is useless elsewhere.");
                   _ -> f(<<"ok">>, <<"admin_ips">>, "The admin pages only accept your IPs", "")
               end,
    [Waf, Flood, AdminIps].

keys() ->
    Weak = [maps:get(<<"name">>, S) || S = #{<<"role">> := R, <<"api_key">> := K} <- np_cluster:servers(), R =/= <<"main">>, is_binary(K), K =/= <<>>, byte_size(K) < 32],
    case {length(np_util:env("NP_INTERNAL_KEY")) < 32, Weak} of
        {false, []} -> [f(<<"ok">>, <<"keys">>, "Server keys are long enough", "")];
        {Main, _} -> [f(<<"high">>, <<"keys">>, "A server key is short", ["A short key can be guessed: ", lists:join(", ", [<<"main server">> || Main] ++ Weak),
                                                                          ". Reinstall the server from Servers to get a new key."])]
    end.

https() ->
    case [S || S = #{<<"id">> := 1} <- np_cluster:servers()] of
        [#{<<"domain">> := D, <<"ssl_status">> := <<"active">>, <<"ssl_enabled">> := true}] when D =/= <<>> ->
            [f(<<"ok">>, <<"https">>, "The panel has HTTPS", ["https://", D])];
        _ -> [f(<<"medium">>, <<"https">>, "The panel has no HTTPS",
                "Admin passwords and sessions cross the internet unencrypted. Add a domain with SSL to the main server in Servers.")]
    end.

%% files the website serves by itself (panel pages, MAG portal)
static_files() ->
    Dirs = [{"", np_util:env("NP_WEB_DIR")}, {"ministra/", "/opt/nexpanel/ministra"}],
    Found = lists:usort([Pre ++ F || {Pre, D} <- Dirs, filelib:is_dir(D), F <- filelib:wildcard("**", D), re:run(F, ?RISKY, [caseless]) =/= nomatch,
                                     not filelib:is_dir(filename:join(D, F))]),
    case Found of
        [] -> [f(<<"ok">>, <<"static">>, "No sensitive file in the website folders", "")];
        _ -> [f(<<"high">>, <<"static">>, "Sensitive-looking files sit in the website folders",
                ["They may be downloadable: ", lists:join(", ", [list_to_binary(F) || F <- lists:sublist(Found, 10)]),
                 [[" (+", integer_to_list(length(Found) - 10), " more)"] || length(Found) > 10], ". Move them out of the website folders."])]
    end.

admins() ->
    Rows = np_db:rows("SELECT username, password_hash FROM users WHERE role = 'admin' AND enabled", []),
    Try = fun(#{<<"username">> := U, <<"password_hash">> := H}) ->
                  [{U, lists:any(fun(P) -> (catch np_util:check_pw(P, H)) =:= true end, [U, <<U/binary, "123">> | ?WEAK])}]
          end,
    Weak = [U || {U, true} <- lists:append(pmap(Try, Rows))],
    case Weak of
        [] -> [f(<<"ok">>, <<"admin_pw">>, "No admin uses a common password", "")];
        _ -> [f(<<"high">>, <<"admin_pw">>, ["Guessable admin password: ", lists:join(", ", Weak)],
                "The password is the username or a very common one (admin, 123456, password...). Change it in Administrators.")]
    end.

%% one server: leaks on its public address + database / internal ports reachable from another of your servers
server(S = #{<<"id">> := Id, <<"name">> := Name}, All) ->
    Ports = [P || {P, _} <- ?PORTS],
    Listen = probe(Id, #{<<"ports">> => Ports}),
    {Open, Prober} = outside([P || P = #{<<"id">> := I} <- All, I =/= Id], #{<<"ports">> => Ports, <<"host">> => maps:get(<<"ip">>, S)}),
    leaks(S) ++ ports(Name, Listen, Open, Prober).

%% the first other server that answers looks at this one from outside
outside([], _) -> {[], undefined};
outside([P = #{<<"id">> := I} | Rest], Body) ->
    case probe(I, Body) of
        #{<<"open">> := O} -> {O, P};
        _ -> outside(Rest, Body)
    end.

probe(Id, Body) ->
    case np_cluster:node_call(Id, "/sec_probe", Body, 15000) of
        {200, B} -> try json:decode(B) catch _:_ -> unknown end;
        _ -> unknown
    end.

ports(Name, unknown, _, _) -> [f(<<"low">>, <<"ports">>, ["Ports of ", Name, " not checked"], "The server did not answer (offline or older version).", Name)];
ports(Name, #{<<"listen">> := L}, Open, Prober) ->
    From = case Prober of undefined -> <<>>; #{<<"name">> := PN} -> PN end,
    Desc = fun(P) -> [proplists:get_value(P, ?PORTS), " (", integer_to_binary(P), ")"] end,
    R = [case {lists:member(P, Open), Prober} of
             {true, _} -> f(<<"high">>, <<"port_open">>, [Desc(P), " of ", Name, " answers from outside"],
                            ["Seen from ", From, ". Unless your firewall only lets your own servers in, anyone on the internet can try it. Close it to the public."], Name);
             {false, undefined} -> f(<<"medium">>, <<"port_listen">>, [Desc(P), " of ", Name, " listens on every network"],
                                     "It could not be tested from outside (no other server). Make sure the firewall closes it, or bind it to 127.0.0.1.", Name);
             {false, _} -> f(<<"low">>, <<"port_listen">>, [Desc(P), " of ", Name, " listens on every network"],
                             ["The firewall blocks it as seen from ", From, "; binding it to 127.0.0.1 would be safer still."], Name)
         end || P <- lists:usort(L ++ Open)],
    case R of
        [] -> [f(<<"ok">>, <<"ports">>, ["No database or internal port of ", Name, " is open to the network"], "", Name)];
        _ -> R
    end.

%% what an outsider gets on the public address (our own requests are never blocked, so this tests the pages themselves)
-define(LEAKS, [{"/internal/settings", internal}, {"/internal/streams", internal}, {"/api/admin/settings", auth}, {"/api/admin/lines", auth},
                {"/api/admin/users?sort=%27", auth}, {"/.env", file}, {"/.git/config", file}, {"/db/schema.sql", file}, {"/schema.sql", file},
                {"/backup.sql", file}, {"/nexpanel.env", file}, {"/assets/../../../../../../etc/passwd", passwd},
                {"/assets/..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd", passwd}, {"/c/../../../../../../etc/passwd", passwd},
                {"/live/../../../../../../etc/passwd", passwd}, {"/player_api.php?username=%27%20or%201=1--&password=x", error}]).

leaks(#{<<"ip">> := Ip, <<"http_port">> := Port, <<"name">> := Name}) ->
    Base = "http://" ++ binary_to_list(Ip) ++ ":" ++ integer_to_list(Port),
    Res = lists:append(pmap(fun({Path, Kind}) ->
                       case httpc:request(get, {Base ++ Path, []}, [{timeout, 8000}, {connect_timeout, 4000}, {autoredirect, false}], [{body_format, binary}]) of
                           {ok, {{_, Code, _}, H, B}} -> [{Path, Kind, Code, H, B}];
                           _ -> [{Path, Kind, error, [], <<>>}]
                       end
               end, ?LEAKS)),
    case [R || R = {_, _, C, _, _} <- Res, C =/= error] of
        [] -> [f(<<"low">>, <<"leaks">>, ["Public address of ", Name, " not checked"], "It did not answer from the main server.", Name)];
        Got ->
            All = lists:append([leak(R, Name) || R <- Got]),
            Bad = [F#{<<"detail">> => iolist_to_binary(["Pages: ", lists:join(", ", lists:usort([D || #{<<"id">> := I2, <<"detail">> := D} <- All, I2 =:= I]))])}
                   || I <- lists:usort([I || #{<<"id">> := I} <- All]), F <- [hd([X || X = #{<<"id">> := I2} <- All, I2 =:= I])]],
            Ver = [f(<<"low">>, <<"version">>, ["The software version is shown by ", Name], ["Header: ", V], Name)
                   || V <- lists:usort([list_to_binary(V) || {_, _, _, H, _} <- Got, {K, V} <- H, string:lowercase(K) =:= "server",
                                                             re:run(V, "[0-9]+\\.[0-9]+|cowboy|nginx/|apache/", [caseless]) =/= nomatch])],
            case Bad ++ Ver of
                [] -> [f(<<"ok">>, <<"leaks">>, ["No leak on the public address of ", Name],
                         [integer_to_binary(length(Got)), " attacks tried: internal API, admin API, secret files, server files, error messages"], Name)];
                L -> L
            end
    end.

leak({Path, Kind, Code, _, B}, Name) ->
    P = list_to_binary(Path),
    Err = [f(<<"medium">>, <<"error_leak">>, ["An error message shows internal details on ", Name], P, Name)
           || re:run(B, "epgsql|stacktrace|\\*\\* exception|syntax error at|goroutine [0-9]|badarg|function_clause", [caseless]) =/= nomatch],
    Err ++ case Kind of
               internal when Code =:= 200 -> [f(<<"high">>, <<"internal_open">>, ["The internal API of ", Name, " answers without its key"], P, Name)];
               auth when Code =:= 200 -> [f(<<"high">>, <<"admin_open">>, ["The admin API of ", Name, " answers without signing in"], P, Name)];
               file when Code =:= 200 -> [f(<<"high">>, <<"file_open">>, ["A secret file can be downloaded from ", Name], P, Name) || not spa(B), B =/= <<>>];
               passwd -> [f(<<"high">>, <<"traversal">>, ["Server files can be read through ", Name], P, Name) || binary:match(B, <<"root:">>) =/= nomatch];
               _ -> []
           end.

spa(B) -> binary:match(B, [<<"<!doctype html">>, <<"<!DOCTYPE html">>, <<"id=\"root\"">>]) =/= nomatch.
