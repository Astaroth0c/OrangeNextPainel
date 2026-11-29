-module(np_cache).
-export([init/0, lget/1, lput/2, ldel/1, bump/0, xt/3, purge/0]).

%% Two levels:
%%  - local ETS: hot small values (settings, live stats, server list) with no global GC cost
%%  - Valkey: rendered Xtream catalogue (player_api / get.php / xmltv) under a version key;
%%    any content change bumps the version so every client gets fresh data at once.
init() ->
    ets:new(np_cache, [named_table, public, set, {read_concurrency, true}, {write_concurrency, true}]),
    ets:new(np_xcache, [named_table, public, set, {read_concurrency, true}, {write_concurrency, true}]),
    ok.

lget(K) -> case ets:lookup(np_cache, K) of [{_, V}] -> V; [] -> undefined end.
lput(K, V) -> ets:insert(np_cache, {K, V}), V.
ldel(K) -> ets:delete(np_cache, K).

ver() ->
    case lget(cv) of
        undefined -> V = np_util:bin(np_kv:q(["INCR", "np:cv"])), lput(cv, V);
        V -> V
    end.

bump() ->
    ets:delete_all_objects(np_xcache),
    lput(cv, np_util:bin(np_kv:q(["INCR", "np:cv"]))),
    ok.

%% cached render with a short lock so a burst of clients after a change runs the query once
xt(Key, Ttl0, Fun) ->
    Ttl = max(10, round(Ttl0 * np_util:si(<<"cache_ttl_s">>, 300) / 300)),
    case {np_db:setting(<<"cache_enabled">>) =/= false, np_live:redis()} of
        {false, _} -> Fun();
        {true, true} -> xt1(Key, Ttl, Fun);
        {true, false} -> xl(iolist_to_binary(Key), Ttl, Fun, 40)
    end.

%% cache in the panel's own memory when Redis is off (cleared on every content change)
xl(K, Ttl, Fun, Tries) ->
    Now = erlang:monotonic_time(second),
    case ets:lookup(np_xcache, K) of
        [{_, V, Exp}] when Exp > Now -> V;
        _ ->
            case Tries > 0 andalso not ets:insert_new(np_xcache, {{lock, K}, Now + 15}) of
                true ->
                    case ets:lookup(np_xcache, {lock, K}) of
                        [{_, LExp}] when LExp < Now -> ets:delete(np_xcache, {lock, K});
                        _ -> timer:sleep(50)
                    end,
                    xl(K, Ttl, Fun, Tries - 1);
                false ->
                    V = try Fun() after ets:delete(np_xcache, {lock, K}) end,
                    _ = is_binary(V) andalso ets:insert(np_xcache, {K, V, Now + Ttl}),
                    V
            end
    end.

purge() ->
    Now = erlang:monotonic_time(second),
    ets:select_delete(np_xcache, [{{'_', '_', '$1'}, [{'<', '$1', Now}], [true]}]),
    ok.

xt1(Key, Ttl, Fun) ->
    K = iolist_to_binary(["np:x:", ver(), ":", Key]),
    case np_kv:q(["GET", K]) of
        B when is_binary(B) -> B;
        _ -> fill(K, Ttl, Fun, 40)
    end.

fill(K, Ttl, Fun, Tries) ->
    case Tries > 0 andalso np_kv:q(["SET", <<K/binary, ":lock">>, "1", "NX", "EX", 15]) =/= <<"OK">> of
        true ->
            timer:sleep(50),
            case np_kv:q(["GET", K]) of
                B when is_binary(B) -> B;
                _ -> fill(K, Ttl, Fun, Tries - 1)
            end;
        false ->
            V = Fun(),
            _ = is_binary(V) andalso np_kv:qp([["SET", K, V, "EX", Ttl], ["DEL", <<K/binary, ":lock">>]]) =/= x,
            V
    end.
