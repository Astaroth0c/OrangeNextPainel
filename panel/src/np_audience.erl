-module(np_audience).
-export([tick/0, admin/4]).

%% Audiência e anticompartilhamento (OrangeNextPainel 1.4.0):
%%
%%   - a cada 5 minutos grava uma amostra (conexões ao vivo, linhas ativas, top 10 canais)
%%     em audience_samples — o painel mostra a curva do dia e o top de canais;
%%   - linhas vistas em mais IPs distintos do que o próprio limite de conexões no último
%%     minuto viram alerta no Telegram (1 aviso por linha a cada 6 h, guardado em Valkey);
%%     com `share_autolock` ligado, a linha é desativada e o bloqueio vai para o log.
%%
%% Tudo consulta live_conns (np_live), que já é mantido pelo motor a cada heartbeat.

-define(WIN_MIN, 60).

tick() ->
    sample(),
    detect_sharing(),
    ok.

%% ---- amostra de audiência ----

sample() ->
    case np_db:row("SELECT count(*)::int AS conns, count(DISTINCT line_id)::int AS lines FROM live_conns") of
        undefined -> ok;
        #{<<"conns">> := C, <<"lines">> := L} ->
            Top = case np_db:json("SELECT coalesce(json_agg(x), '[]') FROM (SELECT content_name AS name, count(*)::int AS conns "
                                  "FROM live_conns WHERE type = 'live' AND content_name <> '' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10) x") of
                      {ok, J} -> J;
                      _ -> <<"[]">>
                  end,
            np_db:q("INSERT INTO audience_samples(conns, lines, top) VALUES ($1,$2,$3::jsonb)", [C, L, Top]),
            keep(C)
    end.

%% guarda amostras do dia corrido (limpeza: mais de 3 dias sai)
keep(_) ->
    np_db:q("DELETE FROM audience_samples WHERE taken_at < now() - interval '3 days'", []).

%% ---- anticompartilhamento: mesma linha em IPs demais ----

detect_sharing() ->
    {ok, _, Rows} = np_db:cq(
        "SELECT l.id, l.username, l.max_connections, l.owner_id, count(DISTINCT c.ip)::int AS ips, "
        "string_agg(DISTINCT c.ip, ', ') AS iplist "
        "FROM live_conns c JOIN lines l ON l.id = c.line_id "
        "WHERE c.last_seen > now() - make_interval(mins => $1) AND c.ip <> '' "
        "GROUP BY l.id, l.username, l.max_connections, l.owner_id "
        "HAVING count(DISTINCT c.ip) > l.max_connections",
        [?WIN_MIN]),
    _ = [alert(R) || R <- Rows],
    ok.

alert(#{<<"id">> := LineId, <<"username">> := User, <<"max_connections">> := Max, <<"ips">> := Ips, <<"iplist">> := IpList}) ->
    Key = <<"np:share:alert:", (integer_to_binary(LineId))/binary>>,
    case np_kv:q(["GET", Key]) of
        <<"1">> -> ok;
        _ ->
            np_kv:qp([["SET", Key, "1", "EX", 21600]]),
            np_log:act(system, <<"audience">>, <<"shared_line">>, <<"line">>, LineId,
                       #{line => User, ips => Ips, max => Max, list => IpList}),
            _ = np_util:sb(<<"share_autolock">>) andalso begin
                np_db:q("UPDATE lines SET enabled = false WHERE id = $1", [LineId]),
                np_log:act(system, <<"audience">>, <<"shared_line_locked">>, <<"line">>, LineId,
                           #{line => User, ips => Ips, max => Max, detail => <<"linha desativada automaticamente">>}),
                true
            end,
            notify(User, Ips, Max, IpList, np_util:sb(<<"share_autolock">>))
    end.

notify(User, Ips, Max, IpList, Locked) ->
    spawn(fun() ->
              try
                  C = np_telegram:config(),
                  case np_telegram:ready(C) of
                      true ->
                          Html = <<"<b>⚠️ Possível compartilhamento</b>\nLinha <b>", User/binary, "</b> em ",
                                   (integer_to_binary(Ips))/binary, " IPs (limite ", (integer_to_binary(Max))/binary, " conexões)\n",
                                   IpList/binary,
                                   case Locked of true -> "\n<b>Linha desativada automaticamente.</b>"; false -> <<>> end>>,
                          np_telegram:deliver(C, Html, <<"audience">>);
                      false -> ok
                  end
              catch _:_ -> ok
              end
          end).

%% ---- API do painel (página Audiência) ----

admin(<<"GET">>, [], Req, _U) ->
    Samples = case np_db:json("SELECT coalesce(json_agg(x ORDER BY x.taken_at), '[]') FROM (SELECT taken_at, conns, lines FROM audience_samples "
                              "WHERE taken_at > now() - interval '24 hours') x") of
                  {ok, J} -> J;
                  _ -> <<"[]">>
              end,
    Top = case np_db:json("SELECT coalesce(json_agg(x), '[]') FROM (SELECT content_name AS name, count(*)::int AS conns "
                          "FROM live_conns WHERE type = 'live' AND content_name <> '' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10) x") of
              {ok, J2} -> J2;
              _ -> <<"[]">>
          end,
    Now = case np_db:row("SELECT count(*)::int AS conns, count(DISTINCT line_id)::int AS lines FROM live_conns") of
              undefined -> #{<<"conns">> => 0, <<"lines">> => 0};
              R -> R
          end,
    Multi = case np_db:json(
                   "SELECT coalesce(json_agg(x), '[]') FROM (SELECT l.id, l.username, l.max_connections AS max_connections, "
                   "count(DISTINCT c.ip)::int AS ips, string_agg(DISTINCT c.ip, ', ') AS iplist "
                   "FROM live_conns c JOIN lines l ON l.id = c.line_id "
                   "WHERE c.last_seen > now() - make_interval(mins => 60) AND c.ip <> '' "
                   "GROUP BY l.id, l.username, l.max_connections HAVING count(DISTINCT c.ip) > l.max_connections LIMIT 50) x") of
                {ok, J3} -> J3;
                _ -> <<"[]">>
            end,
    Churn = case np_db:json(
                   "SELECT coalesce(json_agg(x), '[]') FROM (SELECT id, username, to_char(last_seen, 'YYYY-MM-DD HH24:MI') AS last_seen, "
                   "owner_id FROM lines WHERE enabled AND last_seen IS NOT NULL AND last_seen < now() - interval '30 days' "
                   "ORDER BY last_seen LIMIT 50) x") of
                {ok, J4} -> J4;
                _ -> <<"[]">>
            end,
    np_util:ok(Req, #{<<"now">> => Now, <<"samples">> => Samples, <<"top">> => Top,
                      <<"multiip">> => Multi, <<"churn">> => Churn,
                      <<"share_autolock">> => np_util:sb(<<"share_autolock">>)});
admin(<<"POST">>, [<<"share_autolock">>], Req, U) ->
    {B, _R} = np_util:body(Req),
    V = maps:get(<<"value">>, B, false) =:= true,
    np_db:q("INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            [<<"share_autolock">>, np_util:enc(V)]),
    np_cache:ldel(settings),
    np_log:act(U, np_util:ip(Req), <<"update">>, <<"settings">>, 0, #{<<"share_autolock">> => V}),
    np_util:ok(Req, #{<<"ok">> => true});
admin(_, _, Req, _) -> np_util:err(Req, 404, <<"Not found">>).
