-module(np_acesso).
-export([public/3]).

%% Portal do cliente final (/acesso, OrangeNextPainel 1.5.0): o cliente entra com o usuário e a
%% senha da linha e vê validade, pacote, conexões e situação — sem abrir o painel. A página
%% oferece o link da loja do dono (ou do superior dele) para renovar com Pix e o player público.
%% Consulta limitada por IP (10 por minuto) para não virar dicionário de senhas.

-define(RATE_PER_MIN, 10).

public(<<"POST">>, [<<"login">>], Req) ->
    case np_db:val("SELECT count(*)::int FROM store_orders WHERE ip = $1 AND created_at > now() - interval '1 minute'", [np_util:ip(Req)]) of
        N when is_integer(N), N >= ?RATE_PER_MIN -> np_util:err(Req, 429, <<"Muitas tentativas: aguarde um minuto">>);
        _ -> login(Req)
    end;
public(_, _, Req) -> np_util:err(Req, 404, <<"Not found">>).

login(Req) ->
    {B, R} = np_util:body(Req),
    User = string:trim(np_util:bin(maps:get(<<"username">>, B, <<>>))),
    Pass = np_util:bin(maps:get(<<"password">>, B, <<>>)),
    case byte_size(User) > 0 andalso byte_size(Pass) > 0 of
        false -> np_util:err(R, 400, <<"Informe o usuário e a senha da linha">>);
        true ->
            case np_db:row("SELECT l.id, l.username, l.enabled, l.is_trial, l.max_connections, "
                           "to_char(l.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS expires_at, "
                           "coalesce(p.name, '') AS package_name, l.owner_id "
                           "FROM lines l LEFT JOIN packages p ON p.id = l.package_id "
                           "WHERE l.username = $1 AND l.password = $2", [User, Pass]) of
                undefined -> np_util:err(R, 404, <<"Linha não encontrada: confira usuário e senha">>);
                L ->
                    Oid = maps:get(<<"owner_id">>, L),
                    Store = store_of(Oid),
                    Base = np_util:public_base(Req),
                    np_util:ok(R, #{<<"username">> => maps:get(<<"username">>, L),
                                    <<"enabled">> => maps:get(<<"enabled">>, L),
                                    <<"is_trial">> => maps:get(<<"is_trial">>, L),
                                    <<"max_connections">> => maps:get(<<"max_connections">>, L),
                                    <<"expires_at">> => maps:get(<<"expires_at">>, L, null),
                                    <<"package_name">> => maps:get(<<"package_name">>, L),
                                    <<"store_url">> => case Store of
                                                           #{<<"slug">> := Slug} -> <<Base/binary, "/loja/", Slug/binary>>;
                                                           _ -> null
                                                       end,
                                    <<"brand_color">> => case Store of
                                                             #{<<"brand_color">> := C} when byte_size(C) > 0 -> C;
                                                             _ -> null
                                                         end,
                                    <<"player_url">> => <<Base/binary, "/player">>})
            end
    end.

%% a loja do dono da linha; sem a dele, a do superior (o admin que revende os créditos)
store_of(Oid) when is_integer(Oid) ->
    case np_db:row("SELECT slug, brand_color FROM store_settings WHERE owner_id = $1 AND enabled", [Oid]) of
        undefined ->
            case np_db:val("SELECT parent_id FROM users WHERE id = $1", [Oid]) of
                Pid when is_integer(Pid) -> np_db:row("SELECT slug, brand_color FROM store_settings WHERE owner_id = $1 AND enabled", [Pid]);
                _ -> undefined
            end;
        S -> S
    end;
store_of(_) -> undefined.
