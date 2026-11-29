-module(np_resale).
-behaviour(gen_server).
-export([start_link/0, seen/3, list/1, handle/1]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

%% Anti-resale, alerts only (never blocks): a line watched from too many IPs or countries within a short time.
%% Recent (line, IP) pairs live in an ordered ETS table; one alert per line per 24 h.

start_link() -> gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

seen(Lid, Ip, Cc) when is_integer(Lid), is_binary(Ip), Ip =/= <<>> ->
    gen_server:cast(?MODULE, {seen, Lid, Ip, case Cc of C when is_binary(C) -> C; _ -> <<>> end, erlang:system_time(second)});
seen(_, _, _) -> ok.

list(Status) ->
    W = case Status of <<"handled">> -> "WHERE a.handled"; <<"all">> -> ""; _ -> "WHERE NOT a.handled" end,
    {ok, J} = np_db:json(["SELECT coalesce(json_agg(x ORDER BY x.id DESC), '[]') FROM (SELECT a.*, u.username AS owner_name, l.enabled AS line_enabled "
                          "FROM resale_alerts a LEFT JOIN users u ON u.id = a.owner_id LEFT JOIN lines l ON l.id = a.line_id ", W, " ORDER BY a.id DESC LIMIT 500) x"], []),
    J.

handle(Id) -> np_db:q("UPDATE resale_alerts SET handled = true WHERE id = $1", [Id]).

init([]) ->
    ets:new(np_resale, [named_table, ordered_set, private]),
    ets:new(np_resale_quiet, [named_table, set, private]),
    erlang:send_after(60000, self(), prune),
    {ok, #{}}.

handle_call(_, _, S) -> {reply, ok, S}.

handle_cast({seen, Lid, Ip, Cc, Now}, S) ->
    _ = np_util:sb(<<"resale_alerts">>) andalso begin ets:insert(np_resale, {{Lid, Ip}, Now, Cc}), catch check(Lid, Now) end,
    {noreply, S}.

handle_info(prune, S) ->
    Old = erlang:system_time(second) - window(),
    ets:select_delete(np_resale, [{{'_', '$1', '_'}, [{'<', '$1', Old}], [true]}]),
    ets:select_delete(np_resale_quiet, [{{'_', '$1'}, [{'<', '$1', erlang:system_time(second)}], [true]}]),
    erlang:send_after(60000, self(), prune),
    {noreply, S};
handle_info(_, S) -> {noreply, S}.

window() -> 60 * max(5, np_util:si(<<"resale_window_min">>, 60)).

check(Lid, Now) ->
    Win = window(),
    Seen = [{Ip, Cc} || {{_, Ip}, T, Cc} <- ets:select(np_resale, [{{{Lid, '_'}, '_', '_'}, [], ['$_']}]), T > Now - Win],
    Ips = lists:usort([I || {I, _} <- Seen]),
    Ccs = lists:usort([C || {_, C} <- Seen, C =/= <<>>]),
    MaxCc = max(1, np_util:si(<<"resale_max_countries">>, 1)),
    Extra = max(0, np_util:si(<<"resale_extra_ips">>, 2)),
    Suspect = length(Ips) > 1 + Extra orelse length(Ccs) > MaxCc,
    case Suspect andalso not quiet(Lid, Now) of
        false -> ok;
        true ->
            case np_db:row("SELECT username, owner_id, max_connections FROM lines WHERE id = $1", [Lid]) of
                undefined -> ok;
                #{<<"max_connections">> := Max} = L ->
                    MaxIp = max(1, Max) + Extra,
                    Min = integer_to_binary(Win div 60),
                    Why = [R || {true, R} <- [{length(Ips) > MaxIp, <<(integer_to_binary(length(Ips)))/binary, " IPs in ", Min/binary, " min (limit ", (integer_to_binary(MaxIp))/binary, ")">>},
                                              {length(Ccs) > MaxCc, <<(integer_to_binary(length(Ccs)))/binary, " countries in ", Min/binary, " min">>}]],
                    case Why of
                        [] -> ok;
                        _ ->
                            ets:insert(np_resale_quiet, {Lid, Now + 86400}),
                            np_db:q("INSERT INTO resale_alerts(line_id, username, owner_id, reason, ips, countries) VALUES ($1, $2, $3, $4, $5, $6)",
                                    [Lid, maps:get(<<"username">>, L), maps:get(<<"owner_id">>, L), iolist_to_binary(lists:join(<<" · ">>, Why)),
                                     lists:sublist(Ips, 50), Ccs]),
                            logger:warning("anti-resale alert for line ~p: ~s", [Lid, lists:join(<<", ">>, Why)])
                    end
            end
    end.

%% already alerted in the last 24 h (also after a panel restart)
quiet(Lid, Now) ->
    case ets:lookup(np_resale_quiet, Lid) of
        [{_, Until}] when Until > Now -> true;
        _ ->
            Recent = np_db:val("SELECT count(*) FROM resale_alerts WHERE line_id = $1 AND created_at > now() - interval '24 hours'", [Lid]) > 0,
            _ = Recent andalso ets:insert(np_resale_quiet, {Lid, Now + 3600}),
            Recent
    end.
