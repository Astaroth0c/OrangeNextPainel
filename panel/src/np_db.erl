-module(np_db).
-behaviour(gen_server).
-export([start_link/1, size/0, q/1, q/2, rows/2, row/2, json/2, val/2, tx/1, cq/3, err/1, setting/1, settings/0]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

size() -> 16.

start_link(I) -> gen_server:start_link({local, name(I)}, ?MODULE, I, []).

name(I) -> list_to_atom("np_db_" ++ integer_to_list(I)).
pick() -> name(rand:uniform(size())).

init(_I) ->
    process_flag(trap_exit, true),
    self() ! connect,
    {ok, undefined}.

connect() ->
    epgsql:connect(#{host => np_util:env("NP_DB_HOST"), port => list_to_integer(np_util:env("NP_DB_PORT")),
                     username => np_util:env("NP_DB_USER"), password => np_util:env("NP_DB_PASS"),
                     database => np_util:env("NP_DB_NAME"), timeout => 10000}).

handle_info(connect, _) ->
    case connect() of
        {ok, C} -> {noreply, C};
        {error, E} ->
            logger:error("db connect failed: ~p", [E]),
            erlang:send_after(2000, self(), connect),
            {noreply, undefined}
    end;
handle_info({'EXIT', C, _}, C) -> self() ! connect, {noreply, undefined};
handle_info(_, S) -> {noreply, S}.

handle_call(_, _, undefined) -> {reply, {error, db_down}, undefined};
handle_call({q, Sql, P}, _, C) -> {reply, epgsql:equery(C, Sql, P), C};
handle_call({tx, Fun}, _, C) ->
    {ok, [], []} = epgsql:squery(C, "BEGIN"),
    R = try
            V = Fun(C),
            {ok, [], []} = epgsql:squery(C, "COMMIT"),
            V
        catch Cl:Er:St ->
            epgsql:squery(C, "ROLLBACK"),
            case Er of
                {db, E} -> {error, E};
                _ -> logger:error("tx ~p:~p ~p", [Cl, Er, St]), {error, Er}
            end
        end,
    {reply, R, C}.

handle_cast(_, S) -> {noreply, S}.

q(Sql) -> q(Sql, []).
q(Sql, P) -> gen_server:call(pick(), {q, iolist_to_binary(Sql), P}, 60000).

%% inside tx: query on the transaction connection, throw on error
cq(C, Sql, P) ->
    case epgsql:equery(C, iolist_to_binary(Sql), P) of
        {error, E} -> throw({db, E});
        R -> R
    end.

tx(Fun) -> gen_server:call(pick(), {tx, Fun}, 60000).

cols(Cols) -> [element(2, Cl) || Cl <- Cols].

rows(Sql, P) ->
    case q(Sql, P) of
        {ok, Cols, Rs} -> [maps:from_list(lists:zip(cols(Cols), tuple_to_list(R))) || R <- Rs];
        {ok, _, Cols, Rs} -> [maps:from_list(lists:zip(cols(Cols), tuple_to_list(R))) || R <- Rs];
        Other -> error({db, Other})
    end.

row(Sql, P) ->
    case rows(Sql, P) of [R | _] -> R; [] -> undefined end.

%% single JSON column result -> binary JSON (or <<"null">>)
json(Sql, P) ->
    case q(Sql, P) of
        {ok, _, [{null}]} -> {ok, <<"null">>};
        {ok, _, [{J}]} -> {ok, J};
        {ok, _, []} -> {ok, <<"null">>};
        {ok, _, _, [{null}]} -> {ok, <<"null">>};
        {ok, _, _, [{J}]} -> {ok, J};
        {ok, _, _, []} -> {ok, <<"null">>};
        {error, E} -> {error, E}
    end.

val(Sql, P) ->
    case q(Sql, P) of
        {ok, _, [{V} | _]} -> V;
        {ok, _, _, [{V} | _]} -> V;
        _ -> undefined
    end.

err({error, E}) -> err(E);
err({biz, M}) -> {biz, M};
err(E) when is_tuple(E), tuple_size(E) >= 5 -> {element(4, E), element(5, E)};
err(E) -> {unknown, iolist_to_binary(io_lib:format("~p", [E]))}.

settings() ->
    case json("SELECT json_object_agg(key, value) FROM settings", []) of
        {ok, J} -> json:decode(J);
        _ -> #{}
    end.

%% settings live in local ETS, refreshed every 30 s and dropped on every change (np_admin)
setting(K) ->
    Now = erlang:system_time(second),
    M = case np_cache:lget(settings) of
            {Ts, Map} when Ts + 30 > Now -> Map;
            _ -> Map = settings(), np_cache:lput(settings, {Now, Map}), Map
        end,
    maps:get(K, M, null).
