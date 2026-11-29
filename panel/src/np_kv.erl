-module(np_kv).
-export([start_link/0, q/1, qp/1, rq/1, rqp/1]).

start_link() ->
    Opts = [{host, np_util:env("NP_KV_HOST")}, {port, list_to_integer(np_util:env("NP_KV_PORT"))},
            {password, np_util:env("NP_KV_PASS")}, {reconnect_sleep, 500}],
    eredis:start_link([{name, {local, np_kv_conn}} | Opts]).

%% key/value commands go to Redis (Valkey) or, when Redis is disabled in Settings, to PostgreSQL
q(Cmd) -> case np_live:redis() of true -> rq(Cmd); false -> np_kvpg:q(Cmd) end.
qp(Cmds) -> case np_live:redis() of true -> rqp(Cmds); false -> np_kvpg:qp(Cmds) end.

rq(Cmd) ->
    case eredis:q(np_kv_conn, Cmd, 10000) of
        {ok, V} -> V;
        {error, E} -> logger:error("kv ~p: ~p", [hd(Cmd), E]), undefined
    end.

rqp(Cmds) -> [V || {ok, V} <- eredis:qp(np_kv_conn, Cmds, 10000)].
