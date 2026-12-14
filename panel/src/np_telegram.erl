-module(np_telegram).
-export([handle/4, config/0, defaults/0, rules/2, ready/1, deliver/3, esc/1, send_document/4]).

%% Telegram Bot: alert settings (one row, the bot token never leaves the panel) and the Bot API client
-define(API, "https://api.telegram.org/bot").
-define(RANGE, #{<<"after_s">> => {20, 3600}, <<"pct">> => {50, 99}, <<"for_min">> => {0, 120}, <<"cooldown_min">> => {1, 1440},
                 <<"down_after_s">> => {10, 3600}, <<"flap_cuts">> => {2, 100}, <<"flap_window_min">> => {5, 1440}}).
-define(MAX_CHATS, 10).
-define(MAX_CHANNELS, 3000).

rules_default() ->
    #{<<"offline">> => #{<<"on">> => true, <<"after_s">> => 30},
      <<"engine">> => #{<<"on">> => true},
      <<"cpu">> => #{<<"on">> => true, <<"pct">> => 90, <<"for_min">> => 1},
      <<"ram">> => #{<<"on">> => true, <<"pct">> => 90, <<"for_min">> => 1},
      <<"disk">> => #{<<"on">> => true, <<"pct">> => 90},
      <<"channel_down">> => #{<<"on">> => true},
      <<"channel_flap">> => #{<<"on">> => true}}.

defaults() ->
    #{<<"enabled">> => false, <<"token">> => <<>>, <<"chats">> => [], <<"cooldown_min">> => 15, <<"resolved">> => true,
      <<"channels">> => #{<<"scope">> => <<"always_on">>, <<"ids">> => [], <<"down_after_s">> => 30, <<"flap_cuts">> => 3,
                          <<"flap_window_min">> => 30},
      <<"updates">> => #{<<"available">> => true, <<"done">> => true, <<"failed">> => true},
      <<"defaults">> => rules_default(), <<"servers">> => #{}, <<"bot">> => null}.

config() ->
    case np_db:val("SELECT config::text FROM telegram_config WHERE id = 1", []) of
        B when is_binary(B) -> norm(try json:decode(B) catch _:_ -> #{} end);
        _ -> norm(#{})
    end.

ready(C) -> maps:get(<<"enabled">>, C) andalso maps:get(<<"token">>, C) =/= <<>> andalso maps:get(<<"chats">>, C) =/= [].

%% rules of a server: its own, else the default ones
rules(C, Sid) -> maps:get(integer_to_binary(Sid), maps:get(<<"servers">>, C), maps:get(<<"defaults">>, C)).

%% ---- normalisation: known keys only, with the type of their default; numbers are clamped ----
norm(Raw0) ->
    Raw = case is_map(Raw0) of true -> Raw0; false -> #{} end,
    C = merge(defaults(), Raw),
    Srv = case maps:get(<<"servers">>, Raw, #{}) of M when is_map(M) -> M; _ -> #{} end,
    Ch = maps:get(<<"channels">>, C),
    C#{<<"servers">> := maps:fold(fun(K, V, A) ->
                                      case re:run(K, "^[0-9]+$") of {match, _} when is_map(V) -> A#{K => merge(rules_default(), V)}; _ -> A end
                                  end, #{}, Srv),
       <<"bot">> := case maps:get(<<"bot">>, Raw, null) of B when is_map(B) -> maps:with([<<"username">>, <<"name">>], B); _ -> null end,
       <<"chats">> := chats(maps:get(<<"chats">>, C)),
       <<"channels">> := Ch#{<<"scope">> := case maps:get(<<"scope">>, Ch) of <<"selected">> -> <<"selected">>; _ -> <<"always_on">> end,
                             <<"ids">> := lists:sublist(lists:usort([I || I <- maps:get(<<"ids">>, Ch), is_integer(I), I > 0]), ?MAX_CHANNELS)}}.

merge(D, G) when is_map(D), is_map(G) ->
    maps:map(fun(K, Dv) -> case maps:find(K, G) of {ok, Gv} -> val(K, Dv, Gv); error -> Dv end end, D);
merge(D, _) -> D.

val(_, Dv, Gv) when is_map(Dv) -> merge(Dv, Gv);
val(_, Dv, Gv) when is_boolean(Dv) -> case is_boolean(Gv) of true -> Gv; false -> Dv end;
val(K, Dv, Gv) when is_integer(Dv) -> {Lo, Hi} = maps:get(K, ?RANGE, {0, 1000000}), max(Lo, min(Hi, np_util:int(Gv, Dv)));
val(_, Dv, Gv) when is_binary(Dv) -> case is_binary(Gv) of true -> Gv; false -> Dv end;
val(_, Dv, Gv) when is_list(Dv) -> case is_list(Gv) of true -> Gv; false -> Dv end;
val(_, Dv, _) -> Dv.

chats(L) ->
    Ok = [#{<<"id">> => Id, <<"name">> => name(C)} || C <- L, is_map(C), Id <- [chat_id(maps:get(<<"id">>, C, null))], Id =/= false],
    lists:sublist(dedup(Ok, []), ?MAX_CHATS).

dedup([], Acc) -> lists:reverse(Acc);
dedup([#{<<"id">> := I} = C | T], Acc) ->
    case [x || #{<<"id">> := J} <- Acc, J =:= I] of [] -> dedup(T, [C | Acc]); _ -> dedup(T, Acc) end.

name(C) -> case maps:get(<<"name">>, C, <<>>) of N when is_binary(N) -> string:slice(N, 0, 80); _ -> <<>> end.

%% a numeric chat id (groups are negative) or a public @channel
chat_id(V) when is_integer(V) -> chat_id(integer_to_binary(V));
chat_id(V) when is_binary(V) ->
    T = string:trim(V),
    case re:run(T, "^(-?[0-9]{1,20}|@[A-Za-z0-9_]{5,32})$") of {match, _} -> T; _ -> false end;
chat_id(_) -> false.

valid_token(T) -> re:run(T, "^[0-9]{5,16}:[A-Za-z0-9_-]{30,60}$") =/= nomatch.

%% ---- API (admin, Telegram Bot permission) ----
handle(<<"GET">>, [], Req, _U) -> np_util:ok(Req, view());
handle(<<"GET">>, [<<"feed">>], Req, _U) -> np_util:ok(Req, feed());
handle(<<"GET">>, [<<"channels">>], Req, _U) ->
    case np_util:qv(Req, <<"always_on">>) of
        <<"1">> -> np_util:ok(Req, np_db:rows("SELECT id, name, always_on FROM streams WHERE enabled AND always_on ORDER BY name LIMIT 3000", []));
        _ -> np_util:ok(Req, search(np_util:qv(Req, <<"q">>, <<>>)))
    end;
handle(<<"PUT">>, [], Req, U) -> {B, R} = np_util:body(Req), pcall(R, fun() -> save(B, U, R) end);
handle(<<"POST">>, [<<"test">>], Req, _U) -> {B, R} = np_util:body(Req), pcall(R, fun() -> test(B) end);
handle(<<"POST">>, [<<"detect">>], Req, _U) -> {B, R} = np_util:body(Req), pcall(R, fun() -> detect(B) end);
handle(_, _, Req, _U) -> np_util:err(Req, 404, <<"Not found">>).

pcall(Req, F) ->
    try np_util:ok(Req, F()) catch throw:M when is_binary(M) -> np_util:err(Req, 400, M) end.

view() ->
    C = config(),
    Ch = maps:get(<<"channels">>, C),
    Srv = np_db:rows("SELECT id, name, role FROM servers WHERE enabled ORDER BY id <> 1, role = 'proxy', id", []),
    (feed())#{<<"config">> => public(C),
              <<"servers">> => [S#{<<"live">> => live(I), <<"custom">> => is_map_key(integer_to_binary(I), maps:get(<<"servers">>, C)),
                                   <<"rules">> => rules(C, I)} || S = #{<<"id">> := I} <- Srv],
              <<"channels">> => chan_rows(maps:get(<<"ids">>, Ch)),
              <<"always_on">> => np_db:val("SELECT count(*) FROM streams WHERE enabled AND always_on", []),
              <<"interval_s">> => 5}.

live(I) ->
    case np_cluster:node_stats(I) of
        undefined -> null;
        St -> np_alerts:usage(St)
    end.

feed() ->
    #{<<"active">> => np_alerts:active(),
      <<"log">> => np_db:rows("SELECT id, extract(epoch FROM created_at)::bigint AS at, kind, text, ok, error FROM telegram_log ORDER BY id DESC LIMIT 40", [])}.

public(C) ->
    T = maps:get(<<"token">>, C),
    (maps:without([<<"token">>], C))#{<<"token_set">> => T =/= <<>>,
                                       <<"token_hint">> => case byte_size(T) > 4 of true -> binary:part(T, byte_size(T), -4); false -> <<>> end}.

chan_rows([]) -> [];
chan_rows(Ids) -> np_db:rows("SELECT id, name, always_on FROM streams WHERE id = ANY($1::bigint[]) ORDER BY name", [Ids]).

search(Q0) ->
    Q = string:trim(Q0),
    Like = <<"%", (re:replace(Q, "[%_\\\\]", "\\\\&", [global, {return, binary}]))/binary, "%">>,
    np_db:rows("SELECT id, name, always_on FROM streams WHERE name ILIKE $1 OR id::text = $2 ORDER BY always_on DESC, name LIMIT 30", [Like, Q]).

save(B, U, Req) ->
    Cur = config(),
    {Tok, Bot} = case {maps:get(<<"clear_token">>, B, false), string:trim(np_util:bin(maps:get(<<"token">>, B, <<>>)))} of
                     {true, _} -> {<<>>, null};
                     {_, <<>>} -> {maps:get(<<"token">>, Cur), maps:get(<<"bot">>, Cur)};
                     {_, T} -> {T, me(T)}
                 end,
    New0 = norm(maps:merge(Cur, maps:without([<<"token">>, <<"bot">>, <<"clear_token">>, <<"token_set">>, <<"token_hint">>], B))),
    New = New0#{<<"token">> := Tok, <<"bot">> := Bot},
    maps:get(<<"enabled">>, New) andalso (Tok =:= <<>> orelse maps:get(<<"chats">>, New) =:= [])
        andalso throw(<<"Add the bot token and at least one chat before turning the alerts on">>),
    np_db:q("INSERT INTO telegram_config(id, config, updated_at) VALUES (1, $1::jsonb, now()) "
            "ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_at = now()", [np_util:enc(New)]),
    np_alerts:reload(),
    np_log:act(U, np_util:ip(Req), <<"telegram_settings">>, <<"telegram">>, null,
               #{<<"enabled">> => maps:get(<<"enabled">>, New), <<"chats">> => length(maps:get(<<"chats">>, New)),
                 <<"token_changed">> => Tok =/= maps:get(<<"token">>, Cur)}),
    view().

%% the token typed in the form (not saved yet) or the saved one
token(B) ->
    case string:trim(np_util:bin(maps:get(<<"token">>, B, <<>>))) of
        <<>> -> case maps:get(<<"token">>, config()) of <<>> -> throw(<<"Enter the bot token first">>); T -> T end;
        T -> valid_token(T) orelse throw(<<"This is not a bot token: it looks like 123456789:AAH... (from @BotFather)">>), T
    end.

me(T) ->
    valid_token(T) orelse throw(<<"This is not a bot token: it looks like 123456789:AAH... (from @BotFather)">>),
    case call(T, "getMe", #{}) of
        {ok, #{<<"username">> := Un} = M} -> #{<<"username">> => Un, <<"name">> => maps:get(<<"first_name">>, M, Un)};
        {ok, _} -> throw(<<"Unexpected answer from Telegram">>);
        {error, E} -> throw(<<"Telegram refused this token: ", E/binary>>)
    end.

test(B) ->
    T = token(B),
    Chats = case chats(case maps:get(<<"chats">>, B, []) of L0 when is_list(L0) -> L0; _ -> [] end) of [] -> maps:get(<<"chats">>, config()); L -> L end,
    Chats =:= [] andalso throw(<<"Add at least one chat first">>),
    Svc = service(),
    Html = iolist_to_binary([<<"✅ <b>"/utf8>>, esc(Svc), "</b>\nTest message: server and channel alerts will arrive in this chat."]),
    Rs = [{C, send(T, Id, Html)} || #{<<"id">> := Id} = C <- Chats],
    log(<<"test">>, Html, [E || {_, {error, E}} <- Rs]),
    #{<<"bot">> => me(T), <<"results">> => [C#{<<"ok">> => R =:= ok, <<"error">> => case R of {error, E} -> E; _ -> null end} || {C, R} <- Rs]}.

%% chats that wrote to the bot (or added it) lately: the admin picks theirs instead of looking up ids
detect(B) ->
    T = token(B),
    case call(T, "getUpdates", #{<<"limit">> => 100, <<"timeout">> => 0,
                                 <<"allowed_updates">> => [<<"message">>, <<"channel_post">>, <<"my_chat_member">>]}) of
        {ok, Us} when is_list(Us) ->
            Cs = [Ch || U <- Us, K <- [<<"message">>, <<"channel_post">>, <<"my_chat_member">>],
                        #{<<"chat">> := Ch} <- [maps:get(K, U, #{})], is_map(Ch)],
            L = dedup([#{<<"id">> => integer_to_binary(maps:get(<<"id">>, C)), <<"name">> => chat_name(C),
                         <<"type">> => maps:get(<<"type">>, C, <<>>)} || C <- lists:reverse(Cs), is_integer(maps:get(<<"id">>, C, x))], []),
            #{<<"chats">> => L};
        {ok, _} -> #{<<"chats">> => []};
        {error, E} -> throw(<<"Telegram: ", E/binary>>)
    end.

chat_name(C) ->
    case maps:get(<<"title">>, C, undefined) of
        T when is_binary(T) -> T;
        _ -> string:trim(iolist_to_binary([maps:get(<<"first_name">>, C, <<>>), " ", maps:get(<<"last_name">>, C, <<>>)]))
    end.

%% ---- delivery ----
deliver(C, Html, Kind) ->
    T = maps:get(<<"token">>, C),
    Errs = [E || #{<<"id">> := Id} <- maps:get(<<"chats">>, C), {error, E} <- [send(T, Id, Html)]],
    log(Kind, Html, Errs).

log(Kind, Html, Errs) ->
    Plain = re:replace(re:replace(Html, "<[^>]+>", "", [global, {return, binary}]), "&lt;", "<", [global, {return, binary}]),
    Txt = re:replace(re:replace(Plain, "&gt;", ">", [global, {return, binary}]), "&amp;", "\\&", [global, {return, binary}]),
    np_db:q("INSERT INTO telegram_log(kind, text, ok, error) VALUES ($1, $2, $3, $4)",
            [Kind, Txt, Errs =:= [], iolist_to_binary(lists:join(<<"; ">>, lists:usort(Errs)))]),
    np_db:q("DELETE FROM telegram_log WHERE id <= (SELECT max(id) - 500 FROM telegram_log)", []).

send(T, Chat, Html) ->
    case call(T, "sendMessage", #{<<"chat_id">> => Chat, <<"text">> => Html, <<"parse_mode">> => <<"HTML">>,
                                  <<"disable_web_page_preview">> => true}) of
        {ok, _} -> ok;
        {error, E} -> {error, <<Chat/binary, ": ", E/binary>>}
    end.

%% envia um arquivo (ex.: backup agendado) para um chat, via multipart (Bot API sendDocument)
send_document(T, Chat, Path, Caption) ->
    {_, FName} = lists:last(filename:split(Path)),
    B = "npbnd" ++ integer_to_list(erlang:unique_integer([positive])),
    {ok, Bin} = file:read_file(Path),
    Parts = [field(B, "chat_id", binary_to_list(Chat)),
             field(B, "caption", binary_to_list(Caption)),
             io_lib:format("--~s\r\nContent-Disposition: form-data; name=\"document\"; filename=\"~s\"\r\nContent-Type: application/octet-stream\r\n\r\n", [B, FName]),
             Bin, "\r\n--", B, "--\r\n"],
    Body = iolist_to_binary(Parts),
    Url = os:getenv("NP_TELEGRAM_API", ?API) ++ binary_to_list(T) ++ "/sendDocument",
    Hdr = [{"user-agent", "NexPanel"}],
    Ct = "multipart/form-data; boundary=" ++ B,
    case httpc:request(post, {Url, Hdr, Ct, Body}, [{timeout, 120000}, {connect_timeout, 10000}], [{body_format, binary}]) of
        {ok, {_, _, Resp}} ->
            case catch json:decode(Resp) of
                #{<<"ok">> := true} -> ok;
                #{<<"description">> := D} when is_binary(D) -> {error, D};
                _ -> {error, <<"Unexpected answer from Telegram">>}
            end;
        {error, _} -> {error, <<"Telegram could not be reached from this server">>}
    end.

field(B, Name, Value) ->
    io_lib:format("--~s\r\nContent-Disposition: form-data; name=\"~s\"\r\n\r\n~s\r\n", [B, Name, Value]).

call(T, Method, Params) ->
    Url = os:getenv("NP_TELEGRAM_API", ?API) ++ binary_to_list(T) ++ "/" ++ Method,
    case httpc:request(post, {Url, [{"user-agent", "NexPanel"}], "application/json", np_util:enc(Params)},
                       [{timeout, 10000}, {connect_timeout, 5000}], [{body_format, binary}]) of
        {ok, {_, _, Body}} ->
            case catch json:decode(Body) of
                #{<<"ok">> := true, <<"result">> := R} -> {ok, R};
                #{<<"description">> := D} when is_binary(D) -> {error, D};
                _ -> {error, <<"Unexpected answer from Telegram">>}
            end;
        {error, _} -> {error, <<"Telegram could not be reached from this server">>}
    end.

service() ->
    case np_db:setting(<<"service_name">>) of S when is_binary(S), S =/= <<>> -> S; _ -> <<"NexPanel">> end.

esc(B) ->
    lists:foldl(fun({F, R}, A) -> binary:replace(A, F, R, [global]) end, iolist_to_binary(B),
                [{<<"&">>, <<"&amp;">>}, {<<"<">>, <<"&lt;">>}, {<<">">>, <<"&gt;">>}]).
