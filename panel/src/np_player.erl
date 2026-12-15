-module(np_player).
-export([admin/4, public/3, activate/1]).

%% Player hospedado do OrangeNextPainel (/player, página pública em web/public/player.html).
%% O modo "Minha lista" usa as APIs Xtream do próprio painel (player_api.php com o usuário/senha
%% da linha) — nada novo no backend para listar e tocar. Este módulo cobre o que só o backend pode:
%%   avulso — proxy JSON (api/player/ext/call) para a API Xtream de um servidor de terceiros
%%            (o navegador sofre CORS; o vídeo, não: o <video> carrega a URL do terceiro direto);
%%            exige licença paga (player_licenses), com o Pix configurado pelo administrador;
%%   licenças — compra (QR na tela), consulta de status e administração (lista/cancelar).

-define(EXT_RATE_PER_MIN, 30).

%% ---- API autenticada (api/admin/player/..., só administradores) ----

admin(<<"GET">>, [<<"licenses">>], Req, _U) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.id DESC), '[]') FROM (SELECT id, token, kind, browser_hash, "
                         "amount_cents, expires_at, status, created_at FROM player_licenses LIMIT 200) x", []),
    np_util:ok(Req, J);
admin(<<"GET">>, [<<"apps">>], Req, _U) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.sort, x.id), '[]') FROM (SELECT id, name, url, notes, sort FROM player_apps LIMIT 200) x", []),
    np_util:ok(Req, J);
admin(<<"POST">>, [<<"apps">>], Req, U) ->
    B = np_util:body(Req),
    Name = np_util:bin(maps:get(<<"name">>, B, <<>>)),
    Url = np_util:bin(maps:get(<<"url">>, B, <<>>)),
    Notes = np_util:bin(maps:get(<<"notes">>, B, <<>>)),
    Sort = np_util:si(maps:get(<<"sort">>, B, 0), 0),
    case {byte_size(Name) > 0, valid_url(Url)} of
        {true, true} ->
            case admin_id() of
                undefined -> np_util:err(Req, 400, <<"Painel sem administrador">>);
                Oid ->
                    case np_db:q("INSERT INTO player_apps(owner_id, name, url, notes, sort) VALUES ($1,$2,$3,$4,$5)",
                                 [Oid, Name, Url, Notes, Sort]) of
                        ok -> np_log:act(U, np_util:ip(Req), <<"create">>, <<"player_apps">>, 0, #{<<"name">> => Name}),
                              np_util:ok(Req, #{<<"ok">> => true});
                        E -> np_api:db_error(Req, E)
                    end
            end;
        {false, _} -> np_util:err(Req, 400, <<"Informe o nome do app">>);
        {_, false} -> np_util:err(Req, 400, <<"URL inválida (use http:// ou https://)">>)
    end;
admin(<<"DELETE">>, [<<"apps">>, Id], Req, U) ->
    I = np_util:int(Id, 0),
    case np_db:q("DELETE FROM player_apps WHERE id = $1", [I]) of
        ok -> np_log:act(U, np_util:ip(Req), <<"delete">>, <<"player_apps">>, I, #{}), np_util:ok(Req, #{<<"ok">> => true});
        E -> np_api:db_error(Req, E)
    end;
admin(<<"DELETE">>, [<<"licenses">>, Id], Req, U) ->
    I = np_util:int(Id, 0),
    case np_db:q("DELETE FROM player_licenses WHERE id = $1", [I]) of
        ok -> np_log:act(U, np_util:ip(Req), <<"delete">>, <<"player_licenses">>, I, #{}), np_util:ok(Req, #{<<"ok">> => true});
        E -> np_api:db_error(Req, E)
    end;
admin(_, _, Req, _U) -> np_util:err(Req, 404, <<"Not found">>).

%% ---- API pública do player (sem login de painel) ----

public(<<"POST">>, [<<"license">>, <<"buy">>], Req) ->
    case np_db:val("SELECT count(*)::int FROM player_licenses WHERE browser_hash = $1 AND created_at > now() - interval '1 minute'", [bh(Req)]) of
        N when is_integer(N), N >= 5 -> np_util:err(Req, 429, <<"Too many requests">>);
        _ -> buy(Req)
    end;
public(<<"GET">>, [<<"license">>, Tok, <<"status">>], Req) ->
    case np_db:row("SELECT status, kind, expires_at FROM player_licenses WHERE token = $1", [np_util:bin(Tok)]) of
        undefined -> np_util:err(Req, 404, <<"License not found">>);
        L -> np_util:ok(Req, L)
    end;
public(<<"GET">>, [<<"apps">>], Req) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.sort, x.id), '[]') FROM (SELECT name, url, notes FROM player_apps LIMIT 50) x", []),
    np_util:ok(Req, J);
public(<<"POST">>, [<<"ext">>, <<"call">>], Req) ->
    ext_call(Req);
public(_, _, Req) -> np_util:err(Req, 404, <<"Not found">>).

%% ---- compra da licença (Pix do administrador principal) ----

buy(Req) ->
    case np_util:sb(np_db:setting(<<"player_ext_enabled">>)) of
        false -> np_util:err(Req, 400, <<"O modo avulso não está à venda neste painel">>);
        true ->
            Price = np_util:si(np_db:setting(<<"player_ext_price_cents">>), 0),
            Kind0 = np_db:setting(<<"player_ext_kind">>),
            Kind = case Kind0 of <<"monthly">> -> <<"monthly">>; _ -> <<"lifetime">> end,
            AdminId = admin_id(),
            case {AdminId, Price > 0 andalso np_pix:enabled(AdminId)} of
                {undefined, _} -> np_util:err(Req, 400, <<"Painel sem administrador">>);
                {_, false} -> np_util:err(Req, 400, <<"Pix não configurado pelo administrador do painel">>);
                {_, true} ->
                    Tok = np_util:rand_str(48),
                    KindB = Kind,
                    {ok, _, [{LicId}]} = np_db:cq("INSERT INTO player_licenses(token, owner_id, kind, browser_hash, amount_cents) "
                                                  "VALUES ($1,$2,$3,$4,$5) RETURNING id",
                                                  [Tok, AdminId, KindB, bh(Req), Price]),
                    Desc = case KindB of
                               <<"monthly">> -> <<"Player avulso: licença mensal">>;
                               _ -> <<"Player avulso: licença vitalícia">>
                           end,
                    case np_pix:charge_create(AdminId, <<"player_license">>, LicId, Price, Desc) of
                        {ok, C} ->
                            _ = np_db:q("UPDATE player_licenses SET charge_id = $2 WHERE id = $1", [LicId, maps:get(<<"id">>, C)]),
                            np_util:ok(Req, #{<<"token">> => Tok, <<"status">> => <<"pending">>, <<"kind">> => KindB,
                                              <<"amount_cents">> => Price, <<"qr_payload">> => maps:get(<<"qr_payload">>, C, <<>>),
                                              <<"qr_base64">> => maps:get(<<"qr_base64">>, C, <<>>),
                                              <<"copy_paste">> => maps:get(<<"qr_payload">>, C, <<>>),
                                              <<"expires_at">> => maps:get(<<"expires_at">>, C, <<>>)});
                        {error, M} ->
                            _ = np_db:q("UPDATE player_licenses SET status = 'cancelled' WHERE id = $1", [LicId]),
                            np_util:err(Req, 502, M)
                    end
            end
    end.

%% efeito do pagamento confirmado (np_pix:mark_paid/1)
activate(LicId) ->
    _ = np_db:q("UPDATE player_licenses SET status = 'paid', "
                "expires_at = CASE kind WHEN 'monthly' THEN now() + interval '30 days' ELSE NULL END "
                "WHERE id = $1 AND status = 'pending'", [LicId]),
    np_log:act(system, <<"pix">>, <<"fulfilled">>, <<"player_license">>, LicId, #{}),
    ok.

%% ---- proxy Xtream do modo avulso ----

ext_call(Req) ->
    Tok = np_util:bin(cowboy_req:header(<<"x-player-license">>, Req, <<>>)),
    case license_ok(Tok) of
        false -> np_util:err(Req, 403, <<"Licença do modo avulso ausente ou expirada">>);
        true -> ext_rate(Tok, Req)
    end.

%% rate limit por licença: 30 chamadas/min no Valkey (mesmo padrão do np_auth)
ext_rate(Tok, Req) ->
    Key = <<"nprl:", Tok/binary>>,
    case np_util:int(np_kv:q(["GET", Key])) >= ?EXT_RATE_PER_MIN of
        true -> np_util:err(Req, 429, <<"Too many requests">>);
        false ->
            np_kv:qp([["INCR", Key], ["EXPIRE", Key, 60]]),
            {B, R} = np_util:body(Req),
            Server = np_util:bin(maps:get(<<"server">>, B, <<>>)),
            Action = np_util:bin(maps:get(<<"action">>, B, <<>>)),
            User = np_util:bin(maps:get(<<"username">>, B, <<>>)),
            Pass = np_util:bin(maps:get(<<"password">>, B, <<>>)),
            StreamId = np_util:int(maps:get(<<"stream_id">>, B, 0)),
            Extra = case StreamId > 0 of
                        true -> <<"&stream_id=", (integer_to_binary(StreamId))/binary>>;
                        false -> <<>>
                    end,
            case {safe_server(Server), allowed_action(Action)} of
                {false, _} -> np_util:err(R, 400, <<"Endereço do servidor não permitido">>);
                {_, false} -> np_util:err(R, 400, <<"Ação não permitida">>);
                {true, true} -> do_proxy(R, Server, User, Pass, Action, Extra)
            end
    end.

license_ok(Tok) when byte_size(Tok) >= 20 ->
    case np_db:row("SELECT id, expires_at FROM player_licenses WHERE token = $1 AND status = 'paid'", [Tok]) of
        undefined -> false;
        L -> case maps:get(<<"expires_at">>, L) of
                 null -> true;
                 E when is_binary(E) -> E > iso_now();
                 _ -> true
             end
    end;
license_ok(_) -> false.

do_proxy(R, Server, User, Pass, Action) -> do_proxy(R, Server, User, Pass, Action, <<>>).

do_proxy(R, Server, User, Pass, Action, Extra) ->
    Base = binary_to_list(strip_slash(Server)),
    Url = Base ++ "/player_api.php?username=" ++ binary_to_list(qs(User)) ++
          "&password=" ++ binary_to_list(qs(Pass)) ++
          case Action of
              <<>> -> "";
              A -> "&action=" ++ binary_to_list(qs(A))
          end ++ binary_to_list(Extra),
    application:ensure_all_started(inets),
    application:ensure_all_started(ssl),
    case httpc:request(get, {Url, [{"user-agent", "OrangeNextPlayer/1.0"}]}, [{timeout, 10000}, {connect_timeout, 6000}], [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, Resp}} ->
            case json:decode(Resp) of
                J when is_map(J); is_list(J) -> np_util:ok(R, J);
                _ -> np_util:err(R, 502, <<"O servidor respondeu algo que não é JSON (confira o endereço)">>)
            end;
        {ok, {{_, Code, _}, _, _}} -> np_util:err(R, 502, np_util:bin(["O servidor respondeu ", integer_to_list(Code)]));
        {error, _} -> np_util:err(R, 502, <<"Não foi possível falar com o servidor informado (offline ou endereço errado)">>)
    end.

%% whitelist do proxy: só http(s) e nunca endereços internos (SSRF)
safe_server(Server) ->
    case http_uri_like(Server) of
        {ok, Scheme, Host} ->
            SchemeOk = Scheme =:= <<"http">> orelse Scheme =:= <<"https">>,
            HostLower = string:lowercase(Host),
            HostOk = HostLower =/= <<"localhost">>
                     andalso byte_size(HostLower) > 0
                     andalso not (HostLower =:= <<"::1">> orelse HostLower =:= <<"[::1]">>)
                     andalso not private(HostLower),
            SchemeOk andalso HostOk;
        _ -> false
    end.

http_uri_like(Server) ->
    case binary:split(Server, <<"://">>) of
        [Scheme, Rest] when Scheme =:= <<"http">>; Scheme =:= <<"https">> ->
            HostPart = case binary:split(Rest, <<"/">>) of
                           [H | _] -> H;
                           [] -> Rest
                       end,
            Host = case binary:split(HostPart, <<"@">>) of
                       [_, H2] -> H2;
                       _ -> HostPart
                   end,
            HostNoPort = case binary:split(Host, <<":">>) of
                             [H3 | _] -> H3;
                             _ -> Host
                         end,
            {ok, Scheme, HostNoPort};
        _ -> error
    end.

private(H) when byte_size(H) >= 4 ->
    case private_parts(binary:split(H, <<".">>, [global])) of
        true -> true;
        false ->
            %% IP literal de loopback/privado sem pontos conhecidos
            binary:part(H, 0, 4) =:= <<"127.">>
    end;
private(_) -> true.

private_parts([<<"127">> | _]) -> true;
private_parts([<<"10">> | _]) -> true;
private_parts([<<"192">>, <<"168">> | _]) -> true;
private_parts([<<"172">>, Rest | _]) ->
    case catch binary_to_integer(Rest) of
        V when is_integer(V), V >= 16, V =< 31 -> true;
        _ -> false
    end;
private_parts([<<"169">>, <<"254">> | _]) -> true;
private_parts(_) -> false.

allowed_action(<<>>) -> true;
allowed_action(<<"get_live_categories">>) -> true;
allowed_action(<<"get_live_streams">>) -> true;
allowed_action(<<"get_vod_categories">>) -> true;
allowed_action(<<"get_vod_streams">>) -> true;
allowed_action(<<"get_series_categories">>) -> true;
allowed_action(<<"get_series">>) -> true;
allowed_action(<<"get_series_info">>) -> true;
allowed_action(<<"get_short_epg">>) -> true;   %% guia do canal (catch-up no player)
allowed_action(<<"get_simple_data_table">>) -> true;
allowed_action(<<"get_vod_info">>) -> true;
allowed_action(<<"get_short_epg">>) -> true;
allowed_action(_) -> false.

admin_id() ->
    case np_db:val("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1", []) of
        null -> undefined;
        V when is_integer(V) -> V;
        _ -> undefined
    end.

valid_url(Url) ->
    case Url of
        <<"http://", _/binary>> -> true;
        <<"https://", _/binary>> -> true;
        _ -> false
    end.

bh(Req) ->
    Ip = np_util:ip(Req),
    Ua = np_util:ua(Req),
    binary:encode_hex(crypto:hash(sha256, <<Ip/binary, "|", (np_util:bin(Ua))/binary>>), lowercase).

iso_now() ->
    np_util:bin(calendar:system_time_to_rfc3339(os:system_time(second), [{unit, second}, {offset, "Z"}])).

strip_slash(S) ->
    case binary:part(S, byte_size(S) - 1, 1) of
        <<"/">> -> binary:part(S, 0, byte_size(S) - 1);
        _ -> S
    end.

qs(V) -> binary:replace(np_util:bin(V), [<<" ">>, <<"&">>, <<"?">>, <<"#">>, <<"%">>, <<"\"">>],
                        [<<"%20">>, <<"%26">>, <<"%3F">>, <<"%23">>, <<"%25">>, <<"%22">>], [global]).
