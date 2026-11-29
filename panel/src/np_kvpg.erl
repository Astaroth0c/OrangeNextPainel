-module(np_kvpg).
-export([q/1, qp/1, cleanup/0]).

%% Redis string commands emulated on PostgreSQL (UNLOGGED kv_store), used when Redis is disabled in Settings.
%% Return values mirror eredis: binaries, lists, undefined for nil.

-define(LIVE, "(expires_at IS NULL OR expires_at > now())").

qp(Cmds) -> [q(C) || C <- Cmds].

b(V) -> np_util:bin(V).
up(V) -> string:uppercase(b(V)).

q([Cmd | Args]) ->
    try cmd(up(Cmd), [b(A) || A <- Args])
    catch C:E -> logger:error("kvpg ~p ~p:~p", [Cmd, C, E]), undefined
    end.

cmd(<<"GET">>, [K]) -> one("SELECT v FROM kv_store WHERE k = $1 AND " ?LIVE, [K]);
cmd(<<"SET">>, [K, V | Opts]) ->
    Ttl = case lists:dropwhile(fun(O) -> up(O) =/= <<"EX">> end, Opts) of [_, S | _] -> binary_to_integer(S); _ -> null end,
    Nx = lists:any(fun(O) -> up(O) =:= <<"NX">> end, Opts),
    Sql = ["INSERT INTO kv_store(k, v, expires_at) VALUES ($1, $2, CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(secs => $3::int) END) "
           "ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, expires_at = EXCLUDED.expires_at",
           case Nx of true -> " WHERE kv_store.expires_at IS NOT NULL AND kv_store.expires_at <= now()"; false -> "" end, " RETURNING 1"],
    case np_db:q(Sql, [K, V, Ttl]) of
        {ok, 1, _, _} -> <<"OK">>;
        _ -> undefined
    end;
cmd(<<"DEL">>, Ks) -> n(np_db:q("DELETE FROM kv_store WHERE k = ANY($1::text[])", [Ks]));
cmd(<<"EXISTS">>, [K]) -> b(np_db:val("SELECT count(*) FROM kv_store WHERE k = $1 AND " ?LIVE, [K]));
cmd(<<"INCR">>, [K]) ->
    one("INSERT INTO kv_store(k, v) VALUES ($1, '1') ON CONFLICT (k) DO UPDATE SET "
        "v = CASE WHEN kv_store.expires_at <= now() THEN '1' ELSE (kv_store.v::bigint + 1)::text END, "
        "expires_at = CASE WHEN kv_store.expires_at <= now() THEN NULL ELSE kv_store.expires_at END RETURNING v", [K]);
cmd(<<"EXPIRE">>, [K, S | Opts]) ->
    Nx = case Opts of [O | _] -> up(O) =:= <<"NX">>; _ -> false end,
    n(np_db:q(["UPDATE kv_store SET expires_at = now() + make_interval(secs => $2::int) WHERE k = $1 AND " ?LIVE,
               case Nx of true -> " AND expires_at IS NULL"; false -> "" end], [K, binary_to_integer(S)]));
cmd(<<"TTL">>, [K]) ->
    case np_db:rows("SELECT CASE WHEN expires_at IS NULL THEN -1 ELSE ceil(extract(epoch FROM expires_at - now()))::int END AS t "
                    "FROM kv_store WHERE k = $1 AND " ?LIVE, [K]) of
        [#{<<"t">> := T}] -> b(T);
        [] -> <<"-2">>
    end;
cmd(<<"SCAN">>, [_Cur | Opts]) ->
    Pat = case lists:dropwhile(fun(O) -> up(O) =/= <<"MATCH">> end, Opts) of [_, P | _] -> P; _ -> <<"*">> end,
    Like = binary:replace(binary:replace(Pat, <<"%">>, <<"\\%">>, [global]), <<"*">>, <<"%">>, [global]),
    [<<"0">>, [K || #{<<"k">> := K} <- np_db:rows("SELECT k FROM kv_store WHERE k LIKE $1 AND " ?LIVE, [Like])]];
cmd(C, _) -> logger:warning("kvpg: unsupported command ~s", [C]), undefined.

one(Sql, P) ->
    case np_db:q(Sql, P) of
        {ok, _, [{V} | _]} -> V;
        {ok, _, _, [{V} | _]} -> V;
        _ -> undefined
    end.

n({ok, N}) -> b(N);
n(_) -> <<"0">>.

%% expired keys and dead connections, at most once a minute
cleanup() ->
    Now = np_util:now(),
    case np_cache:lget(kvpg_clean) of
        T when is_integer(T), T + 60 > Now -> ok;
        _ ->
            np_cache:lput(kvpg_clean, Now),
            np_db:q("DELETE FROM kv_store WHERE expires_at <= now()", []),
            np_db:q("DELETE FROM live_conns WHERE last_seen < $1", [Now - 90]),
            ok
    end.
