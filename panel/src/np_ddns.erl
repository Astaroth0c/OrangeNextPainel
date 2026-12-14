-module(np_ddns).
-export([tick/0, handle/4]).

%% DNS dinâmico (OrangeNextPainel): mantém um registro A (Cloudflare) apontando para o
%% IP público atual do servidor. O painel descobre o próprio IP, compara com o último
%% conhecido (settings ddns_last_ip) e atualiza o registro via API quando muda.
%% Loop de 5 min em nexpanel_app (como o key_push_loop). Também "verificar agora" pela UI.

-define(IP_SVC, "https://api.ipify.org").

tick() ->
    case enabled() of
        false -> ok;
        true ->
            case public_ip() of
                <<>> -> logger:warning("ddns: não foi possível descobrir o IP público"), ok;
                Ip ->
                    case np_db:setting(<<"ddns_last_ip">>) of
                        Ip -> ok;
                        _ ->
                            case update_record(Ip) of
                                ok ->
                                    store_last_ip(Ip),
                                    logger:info("ddns: registro atualizado para ~ts", [Ip]);
                                {error, E} -> logger:warning("ddns: falha ao atualizar registro: ~ts", [E])
                            end
                    end
            end
    end.

%% verificação manual pela página Domínios & DNS
handle(<<"POST">>, [<<"ddns">>, <<"check">>], Req, U) ->
    case check_now() of
        {ok, M} -> np_log:act(U, np_util:ip(Req), <<"ddns_check">>, <<"settings">>, null, M), np_util:ok(Req, M);
        {error, E} -> np_util:err(Req, 400, E)
    end;
handle(_, _, Req, _U) -> np_util:err(Req, 404, <<"Not found">>).

check_now() ->
    case enabled() of
        false -> {error, <<"DNS dinâmico está desligado: ligue em Sistema > Configurações gerais">>};
        true ->
            case public_ip() of
                <<>> -> {error, <<"Não foi possível descobrir o IP público deste servidor">>};
                Ip ->
                    case update_record(Ip) of
                        ok -> store_last_ip(Ip), {ok, #{<<"ip">> => Ip, <<"ok">> => true}};
                        {error, E} -> {error, E}
                    end
            end
    end.

enabled() ->
    np_util:sb(<<"ddns_enabled">>) andalso np_db:setting(<<"ddns_token">>) =/= <<>>
        andalso np_db:setting(<<"ddns_zone">>) =/= <<>> andalso np_db:setting(<<"ddns_record">>) =/= <<>>.

public_ip() ->
    application:ensure_all_started(inets),
    application:ensure_all_started(ssl),
    case httpc:request(get, {?IP_SVC, [{"user-agent", "NexPanel"}]}, [{timeout, 10000}, {connect_timeout, 5000}], [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, Body}} ->
            B = string:trim(Body),
            case re:run(B, "^[0-9.]{7,45}$", [{capture, none}]) of match -> B; _ -> <<>> end;
        _ -> <<>>
    end.

update_record(Ip) ->
    Token = np_db:setting(<<"ddns_token">>),
    Zone = np_db:setting(<<"ddns_zone">>),
    Rec = np_db:setting(<<"ddns_record">>),
    Hdr = [{"authorization", "Bearer " ++ binary_to_list(Token)}, {"content-type", "application/json"}, {"user-agent", "NexPanel"}],
    ListUrl = "https://api.cloudflare.com/client/v4/zones/" ++ binary_to_list(Zone) ++ "/dns_records?type=A&name=" ++ binary_to_list(Rec),
    case httpc:request(get, {ListUrl, Hdr}, [{timeout, 15000}, {connect_timeout, 8000}], [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, Body}} ->
            case catch json:decode(Body) of
                #{<<"result">> := [#{<<"id">> := Id} | _]} ->
                    Upd = json:encode(#{<<"type">> => <<"A">>, <<"name">> => Rec, <<"content">> => Ip, <<"ttl">> => 300, <<"proxied">> => false}),
                    PutUrl = "https://api.cloudflare.com/client/v4/zones/" ++ binary_to_list(Zone) ++ "/dns_records/" ++ binary_to_list(Id),
                    case httpc:request(put, {PutUrl, Hdr, "application/json", binary_to_list(Upd)}, [{timeout, 15000}, {connect_timeout, 8000}], [{body_format, binary}]) of
                        {ok, {{_, 200, _}, _, _}} -> ok;
                        {ok, {{_, C, _}, _, RB}} -> {error, err_msg(C, RB)};
                        {error, _} -> {error, <<"Cloudflare não respondeu">>}
                    end;
                #{<<"result">> := []} -> {error, <<"Registro A não encontrado na zona (crie-o uma vez no Cloudflare)">>};
                _ -> {error, <<"Resposta inesperada do Cloudflare (confira token e zona)">>}
            end;
        {ok, {{_, C, _}, _, RB}} -> {error, err_msg(C, RB)};
        {error, _} -> {error, <<"Cloudflare não respondeu">>}
    end.

err_msg(401, _) -> <<"Token do Cloudflare inválido (401)">>;
err_msg(403, _) -> <<"Token sem permissão para esta zona (403)">>;
err_msg(C, B) ->
    D = case catch maps:get(<<"errors">>, json:decode(B)) of
            [#{<<"message">> := M} | _] when is_binary(M) -> M;
            _ -> <<>>
        end,
    np_util:bin(io_lib:format("Cloudflare ~p ~ts", [C, D])).

store_last_ip(Ip) ->
    np_db:q("INSERT INTO settings(key, value) VALUES ('ddns_last_ip', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            [np_util:enc(Ip)]),
    np_cache:ldel(settings).
