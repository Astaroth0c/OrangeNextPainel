-module(np_remind).
-behaviour(gen_server).
-export([start_link/0, run_now/0]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

%% Settings > Lines & Resellers > Expiry reminders, like XC VM: once a day at the chosen hour (panel timezone), each line
%% whose subscription ends within one of the reminder days gets one reminder for the smallest of these days it fits in:
%% a message on its MAG box, a Telegram summary to the admins and/or a webhook call.
-define(TICK_MS, 300000).

start_link() -> gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

%% Settings > "Send reminders now": the same run, without waiting for the hour
run_now() -> gen_server:call(?MODULE, run, 60000).

init([]) ->
    erlang:send_after(60000, self(), tick),
    {ok, #{}}.

handle_call(run, _, S) -> {reply, try run() catch C:E -> logger:warning("np_remind: ~p:~p", [C, E]), #{<<"error">> => <<"reminders failed">>} end, S};
handle_call(_, _, S) -> {reply, ok, S}.

handle_cast(_, S) -> {noreply, S}.

handle_info(tick, S) ->
    erlang:send_after(?TICK_MS, self(), tick),
    catch daily(),
    {noreply, S};
handle_info(_, S) -> {noreply, S}.

tz() -> case np_db:setting(<<"timezone">>) of T when is_binary(T), T =/= <<>> -> T; _ -> <<"UTC">> end.

daily() ->
    #{<<"d">> := Day, <<"h">> := H} = np_db:row("SELECT to_char(now() AT TIME ZONE $1, 'YYYY-MM-DD') AS d, extract(hour FROM now() AT TIME ZONE $1)::int AS h", [tz()]),
    case H >= np_util:si(<<"reminders_hour">>, 10) andalso
         np_kv:q(["SET", <<"np:remind:", Day/binary>>, "1", "NX", "EX", 172800]) =:= <<"OK">> of
        true -> run();
        false -> ok
    end.

days() ->
    lists:usort([D || X <- binary:split(np_util:ss(<<"reminders_days">>), [<<",">>, <<" ">>, <<";">>], [global, trim_all]),
                      D <- [np_util:int(X, 0)], D > 0, D =< 365]).

run() ->
    Days = days(),
    Mag = np_util:sb(<<"reminders_mag">>),
    Tg = np_util:sb(<<"reminders_telegram">>),
    Hook = np_util:ss(<<"reminders_webhook">>),
    case Days =/= [] andalso (Mag orelse Tg orelse Hook =/= <<>>) of
        false -> #{<<"sent">> => 0};
        true ->
            Rows = np_db:rows("SELECT l.id, l.username, coalesce(u.username, '') AS owner, extract(epoch FROM l.expires_at)::bigint AS exp, "
                              "ceil(extract(epoch FROM l.expires_at - now()) / 86400)::int AS days_left, "
                              "to_char(l.expires_at AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS date, "
                              "(SELECT id FROM devices WHERE line_id = l.id AND kind = 'mag' LIMIT 1) AS mag_id "
                              "FROM lines l LEFT JOIN users u ON u.id = l.owner_id "
                              "WHERE l.enabled AND NOT l.is_trial AND l.expires_at > now() AND l.expires_at <= now() + make_interval(days => $1) "
                              "ORDER BY l.expires_at", [lists:max(Days), tz()]),
            Due = [R#{<<"reminder">> => D} || R = #{<<"id">> := Id, <<"exp">> := Exp, <<"days_left">> := Left} <- Rows,
                                              D <- lists:sublist([X || X <- Days, Left =< X], 1),
                                              first(Id, Exp, D)],
            _ = Mag andalso [mag(R) || R <- Due, maps:get(<<"mag_id">>, R) =/= null],
            _ = Tg andalso Due =/= [] andalso telegram(Due),
            _ = Hook =/= <<>> andalso Due =/= [] andalso spawn(fun() -> catch webhook(Hook, Due) end),
            #{<<"sent">> => length(Due), <<"lines">> => [maps:get(<<"username">>, R) || R <- Due]}
    end.

%% one reminder per line, expiry date and reminder day
first(Id, Exp, D) ->
    np_kv:q(["SET", iolist_to_binary(["np:rem:", integer_to_binary(Id), ":", integer_to_binary(Exp), ":", integer_to_binary(D)]),
             "1", "NX", "EX", (D + 2) * 86400]) =:= <<"OK">>.

text(R) ->
    T = case np_util:ss(<<"reminders_message">>) of
            <<>> -> <<"Your subscription ends on {date} ({days} days left). Contact your provider to renew.">>;
            M -> M
        end,
    lists:foldl(fun({K, V}, Acc) -> binary:replace(Acc, K, V, [global]) end, T,
                [{<<"{date}">>, maps:get(<<"date">>, R)}, {<<"{days}">>, integer_to_binary(maps:get(<<"days_left">>, R))},
                 {<<"{username}">>, maps:get(<<"username">>, R)}]).

%% shown by the box at its next watchdog call (about a minute), until the viewer confirms it
mag(R) ->
    np_kv:q(["SET", <<"np:magmsg:", (integer_to_binary(maps:get(<<"mag_id">>, R)))/binary>>, text(R), "EX", 7 * 86400]).

telegram(Due) ->
    Cfg = np_telegram:config(),
    case np_telegram:ready(Cfg) of
        false -> ok;
        true ->
            E = fun np_telegram:esc/1,
            Shown = lists:sublist(Due, 40),
            Items = [[<<"\n• <b>"/utf8>>, E(maps:get(<<"username">>, R)), "</b>",
                      case maps:get(<<"owner">>, R) of <<>> -> ""; O -> [" (", E(O), ")"] end,
                      " ends ", E(maps:get(<<"date">>, R)), <<" — in "/utf8>>, integer_to_binary(maps:get(<<"days_left">>, R)), " day(s)"] || R <- Shown],
            More = case length(Due) - length(Shown) of 0 -> ""; N -> [<<"\n…and "/utf8>>, integer_to_binary(N), " more"] end,
            Html = iolist_to_binary(["<b>Subscriptions ending soon</b> (", integer_to_binary(length(Due)), " line(s))", Items, More]),
            spawn(fun() -> np_telegram:deliver(Cfg, Html, <<"reminder">>) end),
            ok
    end.

webhook(Url, Due) ->
    Body = np_util:enc(#{<<"event">> => <<"lines.expiring">>,
                         <<"lines">> => [maps:with([<<"id">>, <<"username">>, <<"owner">>, <<"date">>, <<"days_left">>, <<"exp">>, <<"message">>], R#{<<"message">> => text(R)})
                                         || R <- Due]}),
    ok = np_util:safe_url(Url),
    httpc:request(post, {binary_to_list(Url), [{"user-agent", "NexPanel"}], "application/json", Body},
                  [{timeout, 10000}, {connect_timeout, 5000}, {autoredirect, false}], []).
