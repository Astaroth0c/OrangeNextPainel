-module(np_dns).
-export([handle/4, check/1]).

%% Gerenciador de DNS do OrangeNextPainel: hostnames dos clientes (ou dos servidores)
%% com o IP esperado; "verificar" resolve o nome agora e compara com o alvo, guardando
%% o resultado (painel > Domínios & DNS). O DNS em si continua no provedor do cliente —
%% aqui fica o mapa de quem aponta para onde e se ainda está correto.

handle(<<"GET">>, [], Req, _U) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.host), '[]') FROM (SELECT id, host, target_ip, note, last_ip, ok, checked_at FROM dns_hosts) x", []),
    np_util:ok(Req, J);
handle(<<"POST">>, [], Req, U) ->
    {B, R} = np_util:body(Req),
    Host = clean_host(maps:get(<<"host">>, B, <<>>)),
    Ip = np_util:bin(maps:get(<<"target_ip">>, B, <<>>)),
    Note = np_util:bin(maps:get(<<"note">>, B, <<>>)),
    case Host =:= <<>> orelse byte_size(Ip) > 45 of
        true -> np_util:err(R, 400, <<"Informe um hostname válido (ex.: tv.cliente.com) e um IP de até 45 caracteres">>);
        false ->
            case np_db:q("INSERT INTO dns_hosts(host, target_ip, note) VALUES ($1,$2,$3) "
                         "ON CONFLICT (host) DO UPDATE SET target_ip = $2, note = $3", [Host, Ip, Note]) of
                ok ->
                    np_log:act(U, np_util:ip(R), <<"update">>, <<"dns_hosts">>, null, #{host => Host, target_ip => Ip}),
                    Res = check(Host),
                    np_util:ok(R, #{<<"check">> => Res});
                E -> np_api:db_error(R, E)
            end
    end;
handle(<<"DELETE">>, [Id], Req, U) ->
    I = np_util:int(Id, 0),
    case np_db:q("DELETE FROM dns_hosts WHERE id = $1", [I]) of
        ok -> np_log:act(U, np_util:ip(Req), <<"delete">>, <<"dns_hosts">>, I, #{}), np_util:ok(Req, #{<<"ok">> => true});
        E -> np_api:db_error(Req, E)
    end;
handle(<<"POST">>, [Id, <<"check">>], Req, _U) ->
    case np_db:val("SELECT host FROM dns_hosts WHERE id = $1", [np_util:int(Id, 0)]) of
        H when is_binary(H) -> np_util:ok(Req, check(H));
        _ -> np_util:err(Req, 404, <<"Host not found">>)
    end;
handle(_, _, Req, _U) -> np_util:err(Req, 404, <<"Not found">>).

%% resolve o host e compara com o alvo guardado; atualiza o registro com o resultado
check(Host) when is_binary(Host) ->
    Ip = resolve(Host),
    case np_db:row("SELECT id, target_ip FROM dns_hosts WHERE host = $1", [Host]) of
        undefined ->
            #{<<"host">> => Host, <<"resolved">> => Ip, <<"ok">> => Ip =/= <<>>};
        R ->
            Target = maps:get(<<"target_ip">>, R),
            Ok = Ip =/= <<>> andalso Ip =:= Target,
            _ = np_db:q("UPDATE dns_hosts SET last_ip = $2, ok = $3, checked_at = now() WHERE id = $1",
                        [maps:get(<<"id">>, R), Ip, Ok]),
            #{<<"host">> => Host, <<"target_ip">> => Target, <<"resolved">> => Ip, <<"ok">> => Ok}
    end.

resolve(Host) ->
    case catch inet:getaddr(binary_to_list(Host), inet) of
        {ok, {A, B, C, D}} -> np_util:bin(integer_to_list(A) ++ "." ++ integer_to_list(B) ++ "." ++ integer_to_list(C) ++ "." ++ integer_to_list(D));
        _ -> <<>>
    end.

clean_host(H0) when is_binary(H0) ->
    H = np_util:bin(string:lowercase(string:trim(H0))),
    case re:run(H, "^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", [{capture, none}]) of
        match -> H;
        _ -> <<>>
    end;
clean_host(_) -> <<>>.
