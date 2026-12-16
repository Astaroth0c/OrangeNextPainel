-module(np_notify).
-export([handle/4, config/0, defaults/0, fire/3, low_stock/1]).

%% Webhook de notificações (OrangeNextPainel 1.4.4): eventos do negócio (pedido na loja,
%% venda paga sem estoque, revendedor novo, estoque de créditos baixo) vão, além do bot do
%% Telegram (quando ligado), para uma URL configurada pelo dono — ex.: gateway de WhatsApp
%% (CallMeBot/Z-API/n8n), automação Make/n8n ou outro sistema. O POST sai em JSON com o
%% segredo no header X-NexPanel-Secret para o receptor validar a origem. Entregas ficam no
%% mesmo log do Telegram (página Bot do Telegram), com kind "webhook:<evento>".

-define(EVENTS, [<<"store_order">>, <<"store_out_of_stock">>, <<"reseller_created">>, <<"low_stock">>]).
-define(K, <<"notify_hook">>).

defaults() ->
    Ev = lists:foldl(fun(E, A) -> A#{E => true} end, #{}, ?EVENTS),
    #{<<"enabled">> => false, <<"url">> => <<>>, <<"secret">> => <<>>,
      <<"events">> => Ev, <<"low_stock_credits">> => 2}.

config() ->
    case np_db:val("SELECT value::text FROM settings WHERE key = 'notify_hook'", []) of
        B when is_binary(B) -> norm(try json:decode(B) catch _:_ -> #{} end);
        _ -> defaults()
    end.

ready(C) ->
    Url = maps:get(<<"url">>, C),
    maps:get(<<"enabled">>, C) andalso is_binary(Url) andalso byte_size(Url) > 8.

on(C, E) -> maps:get(E, maps:get(<<"events">>, C), true).

%% ---- API autenticada (api/admin/notify/..., mesma permissão da página Bot do Telegram) ----

handle(<<"GET">>, [], Req, _U) -> np_util:ok(Req, view());
handle(<<"PUT">>, [], Req, _U) ->
    {B, R} = np_util:body(Req),
    C = norm(B),
    case ready(C) orelse maps:get(<<"url">>, C) =:= <<>> of
        true ->
            case np_db:q("INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                         [?K, np_util:enc(C)]) of
                ok -> np_util:ok(R, view());
                E -> np_api:db_error(R, E)
            end;
        false -> np_util:err(R, 400, <<"URL inválida (use http:// ou https://)">>)
    end;
handle(<<"POST">>, [<<"test">>], Req, _U) ->
    {B, R} = np_util:body(Req),
    C = norm(maps:merge(config(), B)),
    case ready(C) of
        false -> np_util:err(R, 400, <<"Configure a URL e salve antes de testar">>);
        true ->
            Data = #{<<"who">> => <<"teste do OrangeNextPainel">>},
            case post(C, <<"test">>, <<"<b>🔔 Teste do webhook</b>\nSe você leu isto aqui, o OrangeNextPainel está entregando os eventos.">>, Data) of
                ok -> np_util:ok(R, #{<<"ok">> => true});
                {error, M} -> np_util:ok(R, #{<<"ok">> => false, <<"error">> => M})
            end
    end;
handle(_, _, Req, _U) -> np_util:err(Req, 404, <<"Not found">>).

view() ->
    C = config(),
    (defaults())#{<<"enabled">> => maps:get(<<"enabled">>, C), <<"url">> => maps:get(<<"url">>, C),
                  <<"secret">> => maps:get(<<"secret">>, C), <<"events">> => maps:get(<<"events">>, C),
                  <<"low_stock_credits">> => maps:get(<<"low_stock_credits">>, C)}.

%% ---- normalização: só chaves conhecidas, tipos dos padrões ----
norm(Raw0) ->
    Raw = case is_map(Raw0) of true -> Raw0; false -> #{} end,
    D = defaults(),
    Ev0 = case maps:get(<<"events">>, Raw, maps:get(<<"events">>, D)) of M when is_map(M) -> M; _ -> #{} end,
    Ev = lists:foldl(fun(E, A) -> A#{E => np_util:sb(maps:get(E, Ev0, true))} end, #{}, ?EVENTS),
    D#{<<"enabled">> => np_util:sb(maps:get(<<"enabled">>, Raw, false)),
       <<"url">> => url(maps:get(<<"url">>, Raw, <<>>)),
       <<"secret">> => cut(np_util:bin(maps:get(<<"secret">>, Raw, <<>>)), 128),
       <<"events">> => Ev,
       <<"low_stock_credits">> => max(0, min(1000, np_util:int(maps:get(<<"low_stock_credits">>, Raw, 2), 2)))}.

url(U) when is_binary(U) ->
    T = string:trim(U),
    case re:run(T, "^https?://[A-Za-z0-9._~:/?#\\[\\]@!$&'()*+,;=%-]+$") of
        {match, _} when byte_size(T) =< 500 -> T;
        _ -> <<>>
    end;
url(_) -> <<>>.

cut(B, N) when byte_size(B) > N -> binary:part(B, 0, N);
cut(B, _) -> B.

%% ---- disparo: Telegram (se ligado) + webhook (se o evento está assinado) ----
fire(Event, Html, Data) when is_binary(Event) ->
    spawn(fun() ->
              try
                  Tg = np_telegram:config(),
                  _ = np_telegram:ready(Tg) andalso np_telegram:deliver(Tg, Html, Event),
                  C = config(),
                  _ = ready(C) andalso on(C, Event) andalso post(C, Event, Html, Data)
              catch _:_ -> ok
              end
          end),
    ok.

%% saldo do dono de loja abaixo do mínimo (após uma venda debitar): avisa no máximo a cada 6 h
low_stock(Oid) when is_integer(Oid) ->
    spawn(fun() ->
              try
                  C = config(),
                  Th = maps:get(<<"low_stock_credits">>, C),
                  case Th > 0 andalso np_util:sb(np_db:val("SELECT credits < $2::int FROM users WHERE id = $1 AND role = 'reseller'", [Oid, Th])) of
                      true ->
                          Key = <<"np:notify:lowstock:", (integer_to_binary(Oid))/binary>>,
                          case np_kv:q(["GET", Key]) of
                              <<"1">> -> ok;
                              _ ->
                                  np_kv:q(["SET", Key, "1", "EX", "21600"]),
                                  Bal = np_db:val("SELECT credits::float8 FROM users WHERE id = $1", [Oid]),
                                  fire(<<"low_stock">>,
                                       <<"<b>📉 Estoque de créditos baixo</b>\nSeu saldo está em <b>", (np_util:bin(io_lib:format("~.2f", [bal(Bal)])))/binary,
                                       " créditos</b>. Compre um pacote para não perder vendas da loja.">>,
                                       #{<<"credits">> => bal(Bal), <<"threshold">> => Th})
                          end;
                      false -> ok
                  end
              catch _:_ -> ok
              end
          end),
    ok.

bal(B) when is_number(B) -> B;
bal(_) -> 0.0.

%% ---- entrega HTTP ----
post(C, Event, Html, Data) ->
    Body = np_util:enc(#{<<"event">> => Event, <<"text">> => plain(Html), <<"data">> => Data,
                         <<"at">> => iso_now()}),
    Url = binary_to_list(maps:get(<<"url">>, C)),
    Hdr = [{"content-type", "application/json"}, {"user-agent", "NexPanel"}]
          ++ case maps:get(<<"secret">>, C) of
                 <<>> -> [];
                 S -> [{"x-nexpanel-secret", binary_to_list(S)}]
             end,
    case httpc:request(post, {Url, Hdr, "application/json", Body}, [{timeout, 15000}, {connect_timeout, 10000}], [{body_format, binary}]) of
        {ok, {{_, Code, _}, _, _}} when Code >= 200, Code < 300 ->
            log(Event, true, <<"HTTP ", (integer_to_binary(Code))/binary>>), ok;
        {ok, {{_, Code, _}, _, Resp}} ->
            M = cut(cut(np_util:bin(Resp), 200), 200),
            log(Event, false, <<"HTTP ", (integer_to_binary(Code))/binary, ": ", M/binary>>),
            {error, <<"HTTP ", (integer_to_binary(Code))/binary>>};
        {error, E} ->
            M = np_util:bin(io_lib:format("~p", [E])),
            log(Event, false, M),
            {error, <<"Falha de conexão com a URL do webhook">>}
    end.

log(Event, Ok, Info) ->
    np_db:q("INSERT INTO telegram_log(kind, text, ok, error) VALUES ($1, $2, $3, $4)",
            [<<"webhook:", Event/binary>>, Info, Ok, case Ok of true -> <<>>; false -> Info end]),
    np_db:q("DELETE FROM telegram_log WHERE id <= (SELECT max(id) - 500 FROM telegram_log)", []).

plain(Html) ->
    P = re:replace(Html, "<[^>]+>", "", [global, {return, binary}]),
    re:replace(P, "&amp;", "\\&", [global, {return, binary}]).

iso_now() ->
    {{Y, M, D}, {H, I, S}} = calendar:universal_time(),
    np_util:bin(io_lib:format("~4..0B-~2..0B-~2..0BT~2..0B:~2..0B:~2..0BZ", [Y, M, D, H, I, S])).
