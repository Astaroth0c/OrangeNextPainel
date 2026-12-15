-module(np_autorenew).
-export([tick/0, fulfill/1, public_get/2, admin/4]).

%% Renovação automática via Pix (OrangeNextPainel 1.4.0): linhas que vencem em até
%% `autorenew_days` (3 por padrão) recebem, uma vez por semana no máximo, uma cobrança Pix
%% do preço do próprio pacote (aba "Preços (Pix)" da loja do dono). O dono recebe o link
%% público /renovar/<token> no Telegram e repassa ao cliente; quando o Pix cai
%% (webhook/consulta/confirmar), np_pix:fulfill estende a linha com o mesmo pacote
%% (np_reseller:extend_line) e avisa no Telegram. Nada muda créditos: é cobrança em reais.
%%
%% O dono controla tudo na página Pagamentos > Renovação: liga/desliga, dias de antecedência
%% e a lista de cobranças de renovação (a cobrança manual segue existindo na página da linha).

-define(RATE, 30).

%% ---- loop (chamado de hora em hora por nexpanel_app) ----

tick() ->
    case np_util:sb(<<"autorenew_enabled">>) of
        false -> ok;
        _ -> offer()
    end.

offer() ->
    Days = np_util:si(<<"autorenew_days">>, 3),
    {ok, _, Rows} = np_db:cq(
        "SELECT l.id, l.username, l.owner_id, l.package_id, l.expires_at, "
        "p.price_cents, o.username "
        "FROM lines l "
        "JOIN users o ON o.id = l.owner_id "
        "JOIN store_plans p ON p.owner_id = l.owner_id AND p.plan_id = l.package_id AND p.active AND p.price_cents > 0 "
        "JOIN pix_settings s ON s.owner_id = l.owner_id AND s.gateway <> '' "
        "WHERE l.enabled AND NOT l.is_trial AND l.package_id IS NOT NULL AND l.expires_at IS NOT NULL "
        "AND l.expires_at BETWEEN now() AND now() + make_interval(days => $1) "
        "AND NOT EXISTS (SELECT 1 FROM pix_charges c WHERE c.kind = 'renew' AND c.ref_id = l.id AND c.status = 'pending') "
        "AND NOT EXISTS (SELECT 1 FROM pix_charges c WHERE c.kind = 'renew' AND c.ref_id = l.id AND c.status = 'paid' AND c.created_at > l.expires_at - make_interval(days => $1)) "
        "AND NOT EXISTS (SELECT 1 FROM pix_charges c WHERE c.kind = 'renew' AND c.ref_id = l.id AND c.created_at > now() - interval '7 days')",
        [Days]),
    _ = [offer_one(R) || R <- Rows],
    ok.

offer_one(R) ->
    #{<<"id">> := LineId, <<"username">> := LineUser, <<"owner_id">> := Oid,
      <<"package_id">> := Pid, <<"expires_at">> := Exp, <<"price_cents">> := Cents} = R,
    Token = np_util:rand_str(24),
    Desc = <<"Renovação ", LineUser/binary>>,
    case np_pix:charge_create(Oid, <<"renew">>, LineId, Cents, Desc, Token) of
        {ok, _} ->
            np_log:act(system, <<"autorenew">>, <<"charge_created">>, <<"line">>, LineId,
                       #{line => LineUser, package => Pid, amount_cents => Cents, token => Token}),
            notify_owner(R#{<<"token">> => Token}),
            _ = Exp,
            ok;
        {error, E} ->
            np_log:act(system, <<"autorenew">>, <<"charge_failed">>, <<"line">>, LineId,
                       #{line => LineUser, error => np_util:bin(io_lib:format("~p", [E]))})
    end.

notify_owner(#{<<"owner_id">> := Oid, <<"username">> := LineUser, <<"price_cents">> := Cents, <<"token">> := Token}) ->
    spawn(fun() ->
              try
                  C = np_telegram:config(),
                  case np_telegram:ready(C) of
                      true ->
                          Url = <<(base_url())/binary, "/renovar/", Token/binary>>,
                          Html = <<"<b>🔁 Renovação a vencer</b>\nLinha <b>", LineUser/binary, "</b> — ",
                                   (fmt_brl(Cents))/binary, "\nLink para o cliente pagar:\n", Url/binary>>,
                          np_telegram:deliver(C, Html, <<"autorenew">>);
                      false -> ok
                  end
              catch _:_ -> ok
              end
          end),
    _ = Oid,
    ok.

%% ---- pagamento confirmado (np_pix:fulfill) ----

fulfill(ChargeId) ->
    case np_db:row("SELECT ref_id, owner_id FROM pix_charges WHERE id = $1 AND kind = 'renew'", [ChargeId]) of
        undefined -> ok;
        #{<<"ref_id">> := LineId, <<"owner_id">> := Oid} ->
            case np_db:row("SELECT id, username, package_id FROM lines WHERE id = $1", [LineId]) of
                undefined -> ok;
                L ->
                    Owner = np_store:owner_user(Oid),
                    Pid = maps:get(<<"package_id">>, L),
                    G = (np_reseller:grp(Owner))#{<<"package_ids">> => [Pid]},
                    case np_reseller:extend_line(Owner, G, LineId, Pid) of
                        {ok, _} ->
                            np_log:act(system, <<"autorenew">>, <<"renewed">>, <<"line">>, LineId,
                                       #{line => maps:get(<<"username">>, L), package => Pid}),
                            notify_paid(Oid, maps:get(<<"username">>, L)),
                            ok;
                        {error, E} ->
                            np_log:act(system, <<"autorenew">>, <<"renew_failed">>, <<"line">>, LineId,
                                       #{line => maps:get(<<"username">>, L), error => np_util:bin(io_lib:format("~p", [E]))})
                    end
            end
    end.

notify_paid(Oid, LineUser) ->
    spawn(fun() ->
              try
                  case maps:get(<<"username">>, np_store:owner_user(Oid), <<>>) of
                      <<>> -> ok;
                      _ ->
                          C = np_telegram:config(),
                          case np_telegram:ready(C) of
                              true ->
                                  Html = <<"<b>✅ Renovação paga</b>\nLinha <b>", LineUser/binary, "</b> renovada com o mesmo pacote">>,
                                  np_telegram:deliver(C, Html, <<"autorenew">>);
                              false -> ok
                          end
                  end
              catch _:_ -> ok
              end
          end).

%% ---- página pública /renovar/<token> (sem login) ----

public_get(Token, Req) ->
    case rl(Req, Token) of
        false -> np_util:err(Req, 429, <<"Muitas consultas, aguarde um minuto">>);
        true ->
            case np_db:row(
                   "SELECT c.id, c.status, c.amount_cents, c.qr_payload, c.qr_base64, c.gateway, c.expires_at, "
                   "l.username, l.expires_at AS line_expires, o.brand_color "
                   "FROM pix_charges c "
                   "JOIN lines l ON l.id = c.ref_id "
                   "LEFT JOIN store_settings o ON o.owner_id = c.owner_id "
                   "WHERE c.kind = 'renew' AND c.token = $1", [Token]) of
                undefined -> np_util:err(Req, 404, <<"Link de renovação não encontrado">>);
                C ->
                    St = maps:get(<<"status">>, C),
                    case St of
                        <<"paid">> ->
                            New = np_db:val("SELECT expires_at FROM lines WHERE id = (SELECT ref_id FROM pix_charges WHERE id = $1)", [maps:get(<<"id">>, C)]),
                            np_util:ok(Req, C#{<<"status">> => <<"paid">>, <<"new_expires_at">> => fmt(New)});
                        _ ->
                            np_util:ok(Req, C#{<<"expires_at">> => fmt(maps:get(<<"expires_at">>, C)),
                                               <<"line_expires">> => fmt(maps:get(<<"line_expires">>, C))})
                    end
            end
    end.

rl(Req, Token) ->
    Ip = np_util:ip(Req),
    Key = <<"np:rl:renew:", Ip/binary>>,
    N = np_util:int(np_kv:q(["GET", Key])),
    case N >= ?RATE of
        true -> false;
        false -> np_kv:qp([["INCR", Key], ["EXPIRE", Key, 60]]), _ = Token, true
    end.

fmt(null) -> null;
fmt(V) when is_binary(V) -> V;
fmt(V) -> np_util:bin(io_lib:format("~p", [V])).

%% URL pública do painel sem Req (loop em background): domínio principal + porta HTTP
base_url() ->
    case np_domains:default() of
        <<>> -> <<>>;
        H -> np_domains:base(H, none, auto)
    end.

fmt_brl(C) when is_integer(C) ->
    iolist_to_binary(["R$ ", integer_to_binary(C div 100), ",", io_lib:format("~2..0B", [C rem 100])]);
fmt_brl(_) -> <<>>.

%% ---- API do painel (Pagamentos > Renovação) ----

admin(<<"GET">>, [<<"renew">>], Req, U) ->
    O = np_util:int(maps:get(<<"id">>, U)),
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x), '[]') FROM (SELECT c.id, c.status, c.amount_cents, c.token, c.created_at, c.paid_at, "
                         "l.username, l.id AS line_id FROM pix_charges c LEFT JOIN lines l ON l.id = c.ref_id "
                         "WHERE c.kind = 'renew' AND c.owner_id = $1 ORDER BY c.id DESC LIMIT 100) x", [O]),
    np_util:ok(Req, J);
admin(<<"POST">>, [<<"renew">>, Id, <<"confirm">>], Req, U) ->
    O = np_util:int(maps:get(<<"id">>, U)),
    case np_db:val("SELECT owner_id FROM pix_charges WHERE id = $1 AND kind = 'renew'", [np_util:int(Id)]) of
        Own when Own =:= O -> np_pix:mark_paid(np_util:int(Id)), np_util:ok(Req, #{<<"ok">> => true});
        _ -> np_util:err(Req, 404, <<"Cobrança não encontrada">>)
    end;
admin(_, _, Req, _) -> np_util:err(Req, 404, <<"Not found">>).
