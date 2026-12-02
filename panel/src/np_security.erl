-module(np_security).
-export([report/2, log/4, note/4, trusted/0, is_trusted/1, summary/0, manual/3, settings_keys/0, check/1, admin_seen/1, admin_ips/0]).

%% Security center, panel side: the security log (attacks seen by the engines, panel logins, refused areas, bans)
%% and the bans, never on our own servers nor on the never-block lists

-define(KEYS, [<<"waf_enabled">>, <<"waf_mode">>, <<"waf_ban_minutes">>, <<"waf_sqli">>, <<"waf_xss">>, <<"waf_traversal">>, <<"waf_cmd">>,
               <<"waf_scanners">>, <<"waf_probes">>, <<"waf_404_limit">>, <<"waf_denied_limit">>, <<"waf_perm_attacks">>, <<"waf_perm_logins">>,
               <<"waf_whitelist">>, <<"keep_security_days">>,
               %% brute force: app logins (lines), MAG / Enigma2 boxes (MAC), SSH
               <<"bruteforce_username_attempts">>, <<"bruteforce_mac_attempts">>, <<"bruteforce_frequency">>, <<"auth_flood_limit">>,
               <<"auth_flood_seconds">>, <<"ban_minutes">>, <<"waf_ssh">>, <<"ssh_bf_users">>, <<"ssh_bf_fails">>, <<"ssh_bf_fast">>,
               <<"ssh_bf_window">>, <<"ssh_perm_tries">>]).

%% number settings: lowest, highest
-define(RANGES, #{<<"waf_ban_minutes">> => {1, 525600}, <<"keep_security_days">> => {1, 3650}, <<"waf_404_limit">> => {0, 100000},
                  <<"waf_denied_limit">> => {0, 100000}, <<"waf_perm_attacks">> => {0, 100}, <<"waf_perm_logins">> => {0, 100},
                  <<"bruteforce_username_attempts">> => {0, 1000}, <<"bruteforce_mac_attempts">> => {0, 1000}, <<"bruteforce_frequency">> => {10, 86400},
                  <<"auth_flood_limit">> => {0, 10000}, <<"auth_flood_seconds">> => {10, 3600}, <<"ban_minutes">> => {1, 525600},
                  <<"ssh_bf_users">> => {0, 100}, <<"ssh_bf_fails">> => {0, 1000}, <<"ssh_bf_fast">> => {0, 100}, <<"ssh_bf_window">> => {60, 86400},
                  <<"ssh_perm_tries">> => {0, 100}}).

settings_keys() -> ?KEYS.

%% our servers (public and private address) + Settings never-block lists, one IP or CIDR per line
trusted() ->
    Srv = np_cluster:servers(),
    Ips = [Ip || S <- Srv, K <- [<<"ip">>, <<"private_ip">>], Ip <- [maps:get(K, S, null)], is_binary(Ip), Ip =/= <<>>],
    Lists = [V || K <- [<<"waf_whitelist">>, <<"flood_ips_exclude">>, <<"allowed_ips_admin">>], V <- [np_util:ss(K)], V =/= <<>>],
    iolist_to_binary(lists:join(<<"\n">>, Ips ++ Lists)).

%% IPs an admin signed in from (24 h): checked and logged by the engines but never blocked nor banned,
%% so a false alarm cannot lock the owner out
admin_seen(Ip) ->
    K = <<"np:admip:", Ip/binary>>,
    New = np_kv:q(["GET", K]) =/= <<"1">>,
    np_kv:q(["SET", K, <<"1">>, "EX", 86400]),
    New andalso spawn(fun() -> catch np_admin:ctrl_all("/reload_settings", #{}) end),
    ok.

admin_ips() -> iolist_to_binary(lists:join(<<"\n">>, [binary:part(K, 9, byte_size(K) - 9) || K <- scan(<<"0">>, [])])).

scan(Cur, Acc) ->
    case catch np_kv:q(["SCAN", Cur, "MATCH", "np:admip:*", "COUNT", 500]) of
        [<<"0">>, Ks] -> Acc ++ Ks;
        [Next, Ks] when length(Acc) < 5000 -> scan(Next, Acc ++ Ks);
        _ -> Acc
    end.

is_trusted(Ip) -> Ip =:= <<"127.0.0.1">> orelse Ip =:= <<"::1">> orelse np_util:ip_in(Ip, trusted()).

%% batch from an engine: {ip, kind, rule, action, method, path, detail, ua, country, hits}
report(Node, Evs) when is_list(Evs) ->
    Ttl = np_lines:block_ttl(),
    [one(Node, E, Ttl) || E <- lists:sublist(Evs, 2000), is_map(E)],
    ok;
report(_, _) -> ok.

one(Node, E, Ttl) ->
    Ip = txt(E, <<"ip">>, 64),
    case Ip =/= <<>> andalso not is_trusted(Ip) of
        false -> ok;
        true ->
            Kind = txt(E, <<"kind">>, 24),
            Act = txt(E, <<"action">>, 16),
            log(Ip, Kind, Act, #{rule => txt(E, <<"rule">>, 60), method => txt(E, <<"method">>, 10), path => txt(E, <<"path">>, 300),
                                 detail => txt(E, <<"detail">>, 200), ua => txt(E, <<"ua">>, 200), country => txt(E, <<"country">>, 4),
                                 hits => np_util:int(maps:get(<<"hits">>, E, 1), 1), server => Node}),
            case Act of
                <<"banned">> -> np_lines:ban(Ip, Kind, Ttl);
                <<"permanent">> -> np_lines:ban(Ip, Kind, permanent);
                _ -> ok
            end,
            ok
    end.

txt(M, K, N) ->
    case maps:get(K, M, <<>>) of
        V when is_binary(V), byte_size(V) > N -> binary:part(V, 0, N);
        V when is_binary(V) -> V;
        _ -> <<>>
    end.

%% from a panel request: written in the background, the request never waits for it
note(Ip, Kind, Act, Info) when is_binary(Ip), Ip =/= <<>> ->
    case is_trusted(Ip) of
        true -> ok;
        false -> spawn(fun() -> catch log(Ip, Kind, Act, Info) end), ok
    end;
note(_, _, _, _) -> ok.

%% the same IP and kind within 2 minutes adds to the same entry (an attack is one line with its count, not 10 000);
%% the permanent ban is a line of its own
log(Ip, Kind, Act, I) ->
    K = case Act of
            <<"permanent">> -> <<"np:sev:", Kind/binary, ":p:", Ip/binary>>;
            _ -> <<"np:sev:", Kind/binary, ":", Ip/binary>>
        end,
    Hits = max(1, maps:get(hits, I, 1)),
    case np_kv:q(["GET", K]) of
        Id when is_binary(Id) ->
            np_db:q("UPDATE security_events SET hits = hits + $2, last_at = now(), "
                    "action = CASE WHEN $3::text = 'banned' AND action <> 'permanent' THEN $3::text ELSE action END "
                    "WHERE id = $1", [np_util:int(Id), Hits, Act]);
        _ ->
            Id = np_db:val("INSERT INTO security_events(ip, server_id, kind, rule, action, method, path, detail, ua, country, hits) "
                           "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
                           [Ip, maps:get(server, I, 1), Kind, maps:get(rule, I, <<>>), Act, maps:get(method, I, <<>>), maps:get(path, I, <<>>),
                            maps:get(detail, I, <<>>), maps:get(ua, I, <<>>), maps:get(country, I, <<>>), Hits]),
            np_kv:q(["SET", K, integer_to_binary(Id), "EX", 120])
    end,
    ok.

summary() ->
    {ok, J} = np_db:json(
        "SELECT json_build_object("
        "'by_kind', coalesce((SELECT json_agg(x ORDER BY x.hits DESC) FROM (SELECT kind, sum(hits)::bigint AS hits, count(DISTINCT ip) AS ips "
        "  FROM security_events WHERE last_at > now() - interval '24 hours' GROUP BY kind) x), '[]'),"
        "'top_ips', coalesce((SELECT json_agg(x ORDER BY x.hits DESC) FROM (SELECT ip, max(country) AS country, sum(hits)::bigint AS hits, "
        "  array_agg(DISTINCT kind) AS kinds, bool_or(action IN ('banned', 'permanent')) AS banned, max(last_at) AS last_at FROM security_events "
        "  WHERE last_at > now() - interval '24 hours' AND kind NOT IN ('login_failed', 'banned_ip') GROUP BY ip ORDER BY 3 DESC LIMIT 8) x), '[]'),"
        "'hourly', (SELECT json_agg(coalesce(e.hits, 0) ORDER BY h.h) FROM generate_series(date_trunc('hour', now()) - interval '23 hours', "
        "  date_trunc('hour', now()), interval '1 hour') h(h) LEFT JOIN (SELECT date_trunc('hour', created_at) AS h, sum(hits)::bigint AS hits "
        "  FROM security_events WHERE created_at > now() - interval '24 hours' AND kind NOT IN ('login_failed', 'banned_ip') GROUP BY 1) e ON e.h = h.h),"
        "'attacks_24h', (SELECT coalesce(sum(hits), 0) FROM security_events WHERE last_at > now() - interval '24 hours' AND kind NOT IN ('login_failed', 'banned_ip')),"
        "'banned_24h', (SELECT count(DISTINCT ip) FROM security_events WHERE action IN ('banned', 'permanent') AND last_at > now() - interval '24 hours'))", []),
    (json:decode(J))#{<<"bans">> => np_lines:bans(), <<"settings">> => maps:with(?KEYS, np_db:settings()),
                      <<"servers_trusted">> => length([S || S <- np_cluster:servers(), is_binary(maps:get(<<"ip">>, S, null))])}.

%% Security center > Ban an IP (for some minutes, or permanently: until unbanned)
manual(B, U, From) ->
    Typed = string:trim(np_util:bin(maps:get(<<"ip">>, B, <<>>))),
    Perm = maps:get(<<"permanent">>, B, false) =:= true,
    Min = np_util:int(maps:get(<<"minutes">>, B, 60), 60),
    Parsed = inet:parse_strict_address(binary_to_list(Typed)),
    Ip = case Parsed of {ok, A} -> list_to_binary(inet:ntoa(A)); _ -> Typed end,
    case {Parsed, Min} of
        {{error, _}, _} -> {error, <<"Enter a valid IP address">>};
        {_, M} when not Perm, M < 1 orelse M > 525600 -> {error, <<"Duration: 1 minute to 1 year">>};
        _ ->
            case is_trusted(Ip) of
                true -> {error, <<"This IP is one of your servers or in a never-block list">>};
                false ->
                    {Ttl, Act} = case Perm of true -> {permanent, <<"permanent">>}; false -> {60 * Min, <<"banned">>} end,
                    np_lines:ban(Ip, <<"manual">>, Ttl),
                    log(Ip, <<"manual">>, Act, #{detail => <<"banned by ", (maps:get(<<"username">>, U, <<>>))/binary>>}),
                    np_log:act(U, From, <<"ban">>, <<"ip">>, null, #{<<"ip">> => Ip, <<"minutes">> => case Perm of true -> <<"permanent">>; false -> Min end}),
                    {ok, #{<<"ok">> => true}}
            end
    end.

check(B) ->
    Bad = [K || {K, V} <- maps:to_list(B),
                not case {K, maps:find(K, ?RANGES)} of
                        {_, {ok, {Lo, Hi}}} -> is_integer(V) andalso V >= Lo andalso V =< Hi;
                        {<<"waf_mode">>, _} -> lists:member(V, [<<"block">>, <<"log">>]);
                        {<<"waf_whitelist">>, _} -> is_binary(V);
                        _ -> is_boolean(V)
                    end],
    Wrong = case maps:get(<<"waf_whitelist">>, B, <<>>) of
                W when is_binary(W) -> [E || E <- re:split(W, "[\\s,;]+", [trim]), E =/= <<>>, not cidr(E)];
                _ -> []
            end,
    case {Bad, Wrong} of
        {[], []} -> ok;
        {[K | _], _} -> {error, K, <<"invalid value">>};
        _ -> {error, <<"waf_whitelist">>, iolist_to_binary(["not an IP or IP/mask: ", lists:join(", ", lists:sublist(Wrong, 5))])}
    end.

cidr(E) ->
    case binary:split(E, <<"/">>) of
        [A] -> element(1, inet:parse_strict_address(binary_to_list(A))) =:= ok;
        [A, M] ->
            case {inet:parse_strict_address(binary_to_list(A)), catch binary_to_integer(M)} of
                {{ok, Ip}, N} when is_integer(N), N >= 0 -> N =< (case tuple_size(Ip) of 4 -> 32; _ -> 128 end);
                _ -> false
            end;
        _ -> false
    end.
