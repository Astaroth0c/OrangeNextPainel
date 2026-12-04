-module(np_autorestart).
%% Scheduled channel restart (like XUI): a channel restarts on its chosen days at its chosen time, in the panel's time
%% zone. Only a channel running at that moment restarts (an on-demand channel nobody watches stays off), on every server
%% that runs it; its viewers stay connected while the source reconnects.
-behaviour(gen_server).
-export([start_link/0, valid/1, run/1]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

-define(DAYS, [<<"Monday">>, <<"Tuesday">>, <<"Wednesday">>, <<"Thursday">>, <<"Friday">>, <<"Saturday">>, <<"Sunday">>]).

start_link() -> gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

init([]) -> arm(), {ok, <<>>}.

%% 2 s after the start of every minute
arm() -> erlang:send_after(60000 - erlang:system_time(millisecond) rem 60000 + 2000, self(), tick).

handle_info(tick, Last) ->
    arm(),
    try np_o11api:schedule() catch C0:E0 -> logger:error("o11 events: ~p:~p", [C0, E0]) end,
    {noreply, try run(Last) catch C:E -> logger:error("auto restart: ~p:~p", [C, E]), Last end};
handle_info(_, S) -> {noreply, S}.

handle_call(_, _, S) -> {reply, ok, S}.
handle_cast(_, S) -> {noreply, S}.

tz() -> case np_db:setting(<<"timezone">>) of T when is_binary(T), T =/= <<>> -> T; _ -> <<"UTC">> end.

%% the channels due this minute (once per minute, even if the tick comes twice) -> the minute done
run(Last) ->
    Tz = tz(),
    case np_db:val("SELECT to_char(now() AT TIME ZONE $1, 'YYYY-MM-DD HH24:MI')", [Tz]) of
        Last -> Last;
        Minute ->
            Ids = [I || #{<<"id">> := I} <- np_db:rows(
                "SELECT id FROM streams WHERE enabled AND auto_restart->>'at' = to_char(now() AT TIME ZONE $1, 'HH24:MI') "
                "AND auto_restart->'days' @> jsonb_build_array(to_char(now() AT TIME ZONE $1, 'FMDay')) ORDER BY id", [Tz])],
            Ids =/= [] andalso restart(Ids),
            Minute
    end.

restart(Ids) ->
    np_admin:ctrl_ids(<<"restart_running">>, Ids),
    [np_log:act(undefined, <<>>, <<"auto_restart">>, <<"streams">>, I, #{}) || I <- Ids],
    logger:info("auto restart: ~b channel(s)", [length(Ids)]).

%% {} (no scheduled restart) or the days (at least one) and the time HH:MM
valid(null) -> {ok, #{}};
valid(M) when M =:= #{} -> {ok, #{}};
valid(#{<<"days">> := []}) -> {ok, #{}};
valid(#{<<"days">> := D, <<"at">> := At}) when is_list(D), is_binary(At) ->
    case {lists:all(fun(X) -> lists:member(X, ?DAYS) end, D), re:run(At, "^([01][0-9]|2[0-3]):[0-5][0-9]$")} of
        {false, _} -> {error, <<"Auto restart: unknown day (Monday to Sunday)">>};
        {true, nomatch} -> {error, <<"Auto restart: enter the time as HH:MM (00:00 to 23:59)">>};
        {true, _} -> {ok, #{<<"days">> => [X || X <- ?DAYS, lists:member(X, D)], <<"at">> => At}}
    end;
valid(_) -> {error, <<"Auto restart: choose the days and the time">>}.
