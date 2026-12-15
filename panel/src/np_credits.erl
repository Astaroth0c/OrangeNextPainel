-module(np_credits).
-export([admin/4, fulfill/1]).

%% Pacotes de créditos para revenda (OrangeNextPainel): o superior (admin/revendedor) cria pacotes
%% (nome, créditos, preço em R$) que aparecem apenas para os seus subordinados diretos. O sub compra
%% via Pix configurado pelo superior; confirmado o pagamento (np_pix:mark_paid/1), os créditos saem
%% do saldo do vendedor e entram no comprador numa única transação (movimento de estoque — o Pix é
%% receita do vendedor, registrado em credit_purchases).

%% ---- API autenticada (api/admin/packs/... e api/reseller/packs/...) ----

admin(<<"GET">>, [<<"packs">>], Req, U) ->
    Id = maps:get(<<"id">>, U),
    {ok, P} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.price_cents), '[]') FROM (SELECT id, name, credits, price_cents, active FROM credit_packs WHERE owner_id = $1) x", [Id]),
    np_util:ok(Req, P);
admin(<<"POST">>, [<<"packs">>], Req, U) ->
    {B, R} = np_util:body(Req),
    Id = maps:get(<<"id">>, U),
    Name = np_util:bin(maps:get(<<"name">>, B, <<>>)),
    Credits = np_util:int(maps:get(<<"credits">>, B, 0), 0),
    Price = np_util:int(maps:get(<<"price_cents">>, B, 0), 0),
    case Credits =< 0 orelse Price =< 0 of
        true -> np_util:err(R, 400, <<"Informe créditos (> 0) e o preço em centavos (> 0)">>);
        false ->
            case np_db:q("INSERT INTO credit_packs(owner_id, name, credits, price_cents) VALUES ($1,$2,$3,$4)", [Id, Name, Credits, Price]) of
                ok -> np_log:act(U, np_util:ip(R), <<"create">>, <<"credit_packs">>, null, #{credits => Credits, price_cents => Price}), np_util:ok(R, #{<<"ok">> => true});
                E -> np_api:db_error(R, E)
            end
    end;
admin(<<"DELETE">>, [<<"packs">>, P], Req, U) ->
    I = np_util:int(P, 0),
    case np_db:q("DELETE FROM credit_packs WHERE id = $1 AND owner_id = $2", [I, maps:get(<<"id">>, U)]) of
        ok -> np_util:ok(Req, #{<<"ok">> => true});
        E -> np_api:db_error(Req, E)
    end;
admin(<<"GET">>, [<<"purchases">>], Req, U) ->
    Id = maps:get(<<"id">>, U),
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.id DESC), '[]') FROM ("
                         "SELECT cp.id, cp.status, cp.amount_cents, cp.created_at, cp.paid_at, k.name AS pack_name, k.credits, "
                         "u.username AS buyer, s.username AS seller, (cp.buyer_id = $1) AS mine FROM credit_purchases cp "
                         "JOIN credit_packs k ON k.id = cp.pack_id JOIN users u ON u.id = cp.buyer_id JOIN users s ON s.id = cp.seller_id "
                         "WHERE cp.buyer_id = $1 OR cp.seller_id = $1 LIMIT 100) x", [Id]),
    np_util:ok(Req, J);
admin(<<"POST">>, [<<"buy">>], Req, U) ->
    {B, R} = np_util:body(Req),
    Id = maps:get(<<"id">>, U),
    PackId = np_util:int(maps:get(<<"pack_id">>, B, 0), 0),
    Parent = maps:get(<<"parent_id">>, U),
    case np_db:row("SELECT id, name, credits, price_cents FROM credit_packs WHERE id = $1 AND owner_id = $2 AND active", [PackId, Parent]) of
        undefined -> np_util:err(R, 400, <<"Pacote não disponível: confira com quem revende os créditos para você">>);
        P ->
            case np_db:val("SELECT count(*)::int FROM credit_purchases WHERE buyer_id = $1 AND created_at > now() - interval '1 minute'", [Id]) of
                N when is_integer(N), N >= 5 -> np_util:err(R, 429, <<"Muitas compras em sequência: aguarde um minuto">>);
                _ -> buy(U, Parent, P, R)
            end
    end;
admin(_, _, Req, _U) -> np_util:err(Req, 404, <<"Not found">>).

buy(U, Parent, P, R) ->
    Price = maps:get(<<"price_cents">>, P),
    case np_pix:enabled(Parent) of
        false -> np_util:err(R, 400, <<"Quem revende os créditos para você ainda não configurou o Pix (Configurações > Pagamentos)">>);
        true ->
            PName = np_util:bin(maps:get(<<"name">>, P)),
            Credits = maps:get(<<"credits">>, P),
            Desc = <<"Créditos: ", PName/binary, " (", (integer_to_binary(Credits))/binary, " créditos)">>,
            {ok, _, [{PurId}]} = np_db:cq("INSERT INTO credit_purchases(seller_id, buyer_id, pack_id, amount_cents) VALUES ($1,$2,$3,$4) RETURNING id",
                                          [Parent, maps:get(<<"id">>, U), maps:get(<<"id">>, P), Price]),
            case np_pix:charge_create(Parent, <<"credit_pack">>, PurId, Price, Desc) of
                {ok, C} ->
                    _ = np_db:q("UPDATE credit_purchases SET charge_id = $2 WHERE id = $1", [PurId, maps:get(<<"id">>, C)]),
                    np_util:ok(R, #{<<"purchase_id">> => PurId, <<"status">> => <<"pending">>, <<"amount_cents">> => Price,
                                    <<"qr_payload">> => maps:get(<<"qr_payload">>, C, <<>>), <<"qr_base64">> => maps:get(<<"qr_base64">>, C, <<>>),
                                    <<"copy_paste">> => maps:get(<<"qr_payload">>, C, <<>>), <<"expires_at">> => maps:get(<<"expires_at">>, C, <<>>)});
                {error, M} ->
                    _ = np_db:q("UPDATE credit_purchases SET status = 'cancelled' WHERE id = $1", [PurId]),
                    np_util:err(R, 502, M)
            end
    end.

%% ---- efeito do pagamento confirmado (np_pix:mark_paid/1) ----

fulfill(PurchaseId) ->
    case np_db:row("SELECT id, seller_id, buyer_id, pack_id, status FROM credit_purchases WHERE id = $1 AND status = 'pending'", [PurchaseId]) of
        undefined -> ok;
        P ->
            Credits = np_db:val("SELECT credits FROM credit_packs WHERE id = $1", [maps:get(<<"pack_id">>, P)]),
            Seller = maps:get(<<"seller_id">>, P),
            Buyer = maps:get(<<"buyer_id">>, P),
            case np_db:cq("SELECT np_credit($1, $2::numeric, $3, $4, NULL)", [Seller, -Credits, <<"Venda de pacote de créditos">>, Buyer]) of
                {ok, _, _} ->
                    {ok, _, _} = np_db:cq("SELECT np_credit($1, $2::numeric, $3, $4, NULL)", [Buyer, Credits, <<"Pacote de créditos comprado">>, Seller]),
                    _ = np_db:q("UPDATE credit_purchases SET status = 'paid', paid_at = now() WHERE id = $1", [PurchaseId]),
                    np_log:act(system, <<"pix">>, <<"fulfilled">>, <<"credit_pack">>, PurchaseId, #{credits => Credits}),
                    notify_buyer(Buyer, Credits);
                {error, E} ->
                    np_log:act(system, <<"pix">>, <<"fulfill_failed">>, <<"credit_pack">>, PurchaseId, #{error => np_util:bin(io_lib:format("~p", [E]))})
            end
    end.

notify_buyer(_Buyer, Credits) ->
    spawn(fun() ->
              try
                  C = np_telegram:config(),
                  case np_telegram:ready(C) of
                      true ->
                          Msg = <<"<b>💳 Créditos recebidos</b>\n+", (integer_to_binary(Credits))/binary, " créditos no seu saldo">>,
                          np_telegram:deliver(C, Msg, <<"credit_pack">>);
                      false -> ok
                  end
              catch _:_ -> ok
              end
          end),
    ok.
