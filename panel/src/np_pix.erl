-module(np_pix).
-export([admin/4, config/1, enabled/1, charge_create/5, charge_create/6, mark_paid/1, check_pending/0, webhook/2, emv/5]).

%% Cobrança Pix do OrangeNextPainel: adaptadores plugáveis escolhidos pelo dono em
%% Configurações > Pagamentos (por admin, revendedor e sub-revendedor — configuração isolada).
%%   mercadopago — cobrança criada na API do MP (QR + copia-e-cola), confirmação por webhook
%%                 (/api/pix/webhook/<token do dono>, validado consultando a própria API do MP)
%%                 com polling de fallback.
%%   static      — BR Code EMV gerado localmente a partir da chave Pix do dono (CRC16-CCITT);
%%                 confirmação manual (botão Confirmar pagamento).
%% Nenhum pagamento altera créditos aqui: mark_paid/1 despacha para quem criou a cobrança
%% (np_store:fulfill/1, np_credits:fulfill/1, np_player:activate/1) numa única transação.

-define(CHARGE_TTL_MIN, 30).
-define(MP_API, "https://api.mercadopago.com").

%% ---- API autenticada (api/admin/payments/... e api/reseller/payments/...) ----

admin(<<"GET">>, [<<"settings">>], Req, U) ->
    O = maps:get(<<"id">>, U),
    C = config(O),
    Masked = masks(C),
    Url = case maps:get(<<"webhook_token">>, C) of
              <<>> -> <<>>;
              T -> np_util:bin([np_util:public_base(Req), <<"/api/pix/webhook/">>, T])
          end,
    np_util:ok(Req, Masked#{<<"webhook_url">> => Url});
admin(<<"POST">>, [<<"settings">>], Req, U) ->
    {B, R} = np_util:body(Req),
    O = maps:get(<<"id">>, U),
    Old = config(O),
    Gateway = gw(maps:get(<<"gateway">>, B, <<"none">>)),
    MpTok = keep_masked(maps:get(<<"mp_token">>, B, <<>>), maps:get(<<"mp_token">>, Old)),
    StaticKey = np_util:bin(maps:get(<<"static_key">>, B, <<>>)),
    StaticName = name25(np_util:bin(maps:get(<<"static_name">>, B, <<>>))),
    StaticCity = name15(np_util:bin(maps:get(<<"static_city">>, B, <<>>))),
    Hold = maps:get(<<"pix_hold">>, B, true) =:= true,
    Tok = case maps:get(<<"webhook_token">>, Old) of
              T when byte_size(T) >= 20 -> T;
              _ -> np_util:rand_str(32)
          end,
    case np_db:q("INSERT INTO pix_settings(owner_id, gateway, mp_token, static_key, static_name, static_city, pix_hold, webhook_token) "
                 "VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (owner_id) DO UPDATE SET gateway = $2, mp_token = $3, "
                 "static_key = $4, static_name = $5, static_city = $6, pix_hold = $7, webhook_token = $8",
                 [O, Gateway, MpTok, StaticKey, StaticName, StaticCity, Hold, Tok]) of
        ok ->
            np_log:act(U, np_util:ip(R), <<"update">>, <<"pix_settings">>, O, #{gateway => Gateway}),
            np_util:ok(R, masks(config(O)));
        E -> np_api:db_error(R, E)
    end;
admin(<<"GET">>, [<<"charges">>], Req, U) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.id DESC), '[]') FROM (SELECT id, kind, ref_id, gateway, txid, "
                         "amount_cents, status, created_at, expires_at, paid_at FROM pix_charges WHERE owner_id = $1 LIMIT 100) x",
                         [maps:get(<<"id">>, U)]),
    np_util:ok(Req, J);
admin(<<"GET">>, [<<"revenue">>], Req, U) ->
    %% faturamento mensal por tipo de cobrança (12 meses), para a aba Resumo dos Pagamentos
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.month DESC), '[]') FROM ("
                         "SELECT to_char(date_trunc('month', paid_at), 'YYYY-MM') AS month, "
                         "sum(case when kind = 'store_order' then amount_cents else 0 end)::bigint AS store_cents, "
                         "sum(case when kind = 'credit_pack' then amount_cents else 0 end)::bigint AS credits_cents, "
                         "sum(case when kind = 'renew' then amount_cents else 0 end)::bigint AS renew_cents, "
                         "sum(case when kind = 'player_license' then amount_cents else 0 end)::bigint AS player_cents, "
                         "sum(amount_cents)::bigint AS total_cents, count(*)::int AS count "
                         "FROM pix_charges WHERE owner_id = $1 AND status = 'paid' AND paid_at > now() - interval '12 months' "
                         "GROUP BY 1) x", [maps:get(<<"id">>, U)]),
    np_util:ok(Req, J);
admin(<<"POST">>, [<<"charges">>, Id, <<"confirm">>], Req, U) ->
    %% confirmação manual (gateway static): o dono viu o dinheiro cair e libera
    I = np_util:int(Id, 0),
    case np_db:row("SELECT id, owner_id, status FROM pix_charges WHERE id = $1 AND owner_id = $2", [I, maps:get(<<"id">>, U)]) of
        undefined -> np_util:err(Req, 404, <<"Charge not found">>);
        C -> case maps:get(<<"status">>, C) of
                 <<"pending">> ->
                     np_log:act(U, np_util:ip(Req), <<"confirm">>, <<"pix_charges">>, I, #{}),
                     mark_paid(I);
                 _ -> np_util:ok(Req, #{<<"ok">> => true})
             end
    end;
admin(_, _, Req, _U) -> np_util:err(Req, 404, <<"Not found">>).

%% ---- criação de cobrança ----

%% charge_create(Owner, Kind, RefId, AmountCents, Desc) -> {ok, Charge} | {error, Msg}
charge_create(Owner, Kind, RefId, AmountCents, Desc) when is_integer(AmountCents), AmountCents > 0 ->
    C = config(Owner),
    case gw_valid(maps:get(<<"gateway">>, C)) of
        false -> {error, <<"Pix não configurado neste painel">>};
        true ->
            case create(maps:get(<<"gateway">>, C), Owner, C, AmountCents, Desc) of
                {ok, Charge} ->
                    Expires = expires_at(),
                    {ok, _, [{Id}]} = np_db:cq("INSERT INTO pix_charges(owner_id, kind, ref_id, gateway, txid, amount_cents, qr_payload, qr_base64, expires_at) "
                                               "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
                                               [Owner, Kind, RefId, maps:get(<<"gateway">>, C), maps:get(<<"txid">>, Charge, <<>>),
                                                AmountCents, maps:get(<<"qr_payload">>, Charge, <<>>), maps:get(<<"qr_base64">>, Charge, <<>>), Expires]),
                    {ok, Charge#{<<"id">> => Id, <<"expires_at">> => Expires}};
                {error, _} = E -> E
            end
    end;
charge_create(_, _, _, _, _) -> {error, <<"Valor inválido">>}.

%% variante com token público (renovação self-service): o link /renovar/<token> mostra o QR sem login
charge_create(Owner, Kind, RefId, AmountCents, Desc, Token) ->
    case charge_create(Owner, Kind, RefId, AmountCents, Desc) of
        {ok, C} ->
            _ = np_db:q("UPDATE pix_charges SET token = $2 WHERE id = $1", [maps:get(<<"id">>, C), Token]),
            {ok, C};
        E -> E
    end.

create(<<"mercadopago">>, _Owner, C, AmountCents, Desc) ->
    Tok = maps:get(<<"mp_token">>, C),
    Body = json:encode(#{<<"transaction_amount">> => AmountCents / 100,
                         <<"payment_method_id">> => <<"pix">>,
                         <<"description">> => short(Desc, 120),
                         <<"external_reference">> => <<"orangenext">>}),
    Hdr = [{"authorization", "Bearer " ++ binary_to_list(Tok)},
           {"x-idempotency-key", binary_to_list(np_util:rand_str(24))},
           {"content-type", "application/json"}],
    case mp_req(post, ?MP_API ++ "/v1/payments", Hdr, Body) of
        {ok, J} ->
            Td = maps:get(<<"point_of_interaction">>, J, #{}),
            Tx = maps:get(<<"transaction_data">>, Td, #{}),
            {ok, #{<<"txid">> => np_util:bin(maps:get(<<"id">>, J, <<>>)),
                   <<"qr_payload">> => np_util:bin(maps:get(<<"qr_code">>, Tx, <<>>)),
                   <<"qr_base64">> => np_util:bin(maps:get(<<"qr_code_base64">>, Tx, <<>>))}};
        {error, _} = E -> E
    end;
create(<<"static">>, _Owner, C, AmountCents, _Desc) ->
    Key = maps:get(<<"static_key">>, C),
    case byte_size(Key) > 0 of
        false -> {error, <<"Chave Pix não configurada">>};
        true ->
            Txid = np_util:rand_str(25),
            Payload = emv(Key, maps:get(<<"static_name">>, C), maps:get(<<"static_city">>, C), Txid, AmountCents),
            {ok, #{<<"txid">> => Txid, <<"qr_payload">> => Payload, <<"qr_base64">> => <<>>}}
    end;
create(_, _, _, _, _) -> {error, <<"Pix não configurado">>}.

%% ---- confirmação ----

%% mark_paid(ChargeId): idempotente; os efeitos (linha, créditos, licença) acontecem uma única vez
mark_paid(Id) ->
    {ok, _, Res} = np_db:cq("UPDATE pix_charges SET status = 'paid', paid_at = now() WHERE id = $1 AND status = 'pending' "
                            "RETURNING kind, ref_id, owner_id, amount_cents", [Id]),
    case Res of
        [] -> ok;   %% já paga, expirada ou cancelada: no-op
        [{Kind, RefId, Owner, Amount}] ->
            try fulfill(Kind, RefId, Owner, Amount)
            catch C:R:S ->
                np_log:act(system, <<"pix">>, <<"fulfill_error">>, Kind, RefId,
                           #{error => np_util:bin(io_lib:format("~p:~p ~p", [C, R, S]))})
            end,
            ok
    end.

fulfill(<<"store_order">>, RefId, _Owner, _Amount) -> np_store:fulfill(RefId);
fulfill(<<"credit_pack">>, RefId, _Owner, _Amount) -> np_credits:fulfill(RefId);
fulfill(<<"player_license">>, RefId, _Owner, _Amount) -> np_player:activate(RefId);
fulfill(<<"renew">>, RefId, _Owner, _Amount) -> np_autorenew:fulfill(RefId);
fulfill(_, _, _, _) -> ok.

%% ---- webhook público (api/pix/webhook/:token) ----

webhook(Req, Token) ->
    Ip = np_util:ip(Req),
    case np_db:val("SELECT count(*)::int FROM pix_charges WHERE owner_id = (SELECT owner_id FROM pix_settings WHERE webhook_token = $1) "
                   "AND created_at > now() - interval '1 minute'", [Token]) of
        N when is_integer(N), N >= 60 -> np_util:err(Req, 429, <<"Too many requests">>);
        _ -> webhook(Req, Token, Ip)
    end.

webhook(Req, Token, _Ip) ->
    case np_db:row("SELECT owner_id, gateway, mp_token FROM pix_settings WHERE webhook_token = $1 AND gateway = 'mercadopago'", [Token]) of
        undefined -> np_util:err(Req, 404, <<"Not found">>);
        C ->
            {B, R} = np_util:body(Req),
            J = try json:decode(B) catch _:_ -> #{} end,
            Data = maps:get(<<"data">>, J, #{}),
            MpId = np_util:bin(maps:get(<<"id">>, Data, <<>>)),
            case maps:get(<<"type">>, J, <<>>) =:= <<"payment">> andalso MpId =/= <<>> of
                false -> np_util:ok(R, #{<<"ok">> => true});
                true ->
                    Hdr = [{"authorization", "Bearer " ++ binary_to_list(maps:get(<<"mp_token">>, C))}],
                    case mp_req(get, ?MP_API ++ "/v1/payments/" ++ binary_to_list(MpId), Hdr, <<>>) of
                        {ok, PJ} ->
                            Approved = maps:get(<<"status">>, PJ, <<>>) =:= <<"approved">>,
                            case Approved of
                                true ->
                                    Charge = np_db:row("SELECT id FROM pix_charges WHERE owner_id = $1 AND txid = $2 AND status = 'pending'",
                                                       [maps:get(<<"owner_id">>, C), MpId]),
                                    case Charge of
                                        undefined -> ok;
                                        _ -> mark_paid(maps:get(<<"id">>, Charge))
                                    end;
                                false -> ok
                            end,
                            np_util:ok(R, #{<<"ok">> => true});
                        {error, _} -> np_util:ok(R, #{<<"ok">> => true})  %% o polling de fallback cobre
                    end
            end
    end.

%% ---- polling (loop de 10 s no nexpanel_app) ----

check_pending() ->
    %% 1) Mercado Pago: consulta cada cobrança pendente ainda dentro do prazo
    Pending = np_db:q("SELECT c.id, c.txid, c.owner_id, s.mp_token FROM pix_charges c "
                      "JOIN pix_settings s ON s.owner_id = c.owner_id "
                      "WHERE c.status = 'pending' AND c.gateway = 'mercadopago' AND c.expires_at > now() LIMIT 50", []),
    [begin
         Hdr = [{"authorization", "Bearer " ++ binary_to_list(Tok)}],
         case mp_req(get, ?MP_API ++ "/v1/payments/" ++ binary_to_list(Txid), Hdr, <<>>) of
             {ok, J} -> maps:get(<<"status">>, J, <<>>) =:= <<"approved">> andalso mark_paid(Id);
             {error, _} -> ok
         end
     end || {Id, Txid, _Owner, Tok} <- Pending, Txid =/= <<>>],
    %% 2) expira o que passou do prazo (pedido pendente vira cancelled; nada foi debitado)
    _ = np_db:q("UPDATE pix_charges SET status = 'expired' WHERE status = 'pending' AND expires_at < now()", []),
    _ = np_db:q("UPDATE store_orders SET status = 'cancelled' WHERE status = 'pending' AND id IN "
                "(SELECT ref_id FROM pix_charges WHERE kind = 'store_order' AND status = 'expired')", []),
    _ = np_db:q("UPDATE credit_purchases SET status = 'expired' WHERE status = 'pending' AND id IN "
                "(SELECT ref_id FROM pix_charges WHERE kind = 'credit_pack' AND status = 'expired')", []),
    _ = np_db:q("UPDATE player_licenses SET status = 'cancelled' WHERE status = 'pending' AND id IN "
                "(SELECT ref_id FROM pix_charges WHERE kind = 'player_license' AND status = 'expired')", []),
    ok.

%% ---- helpers públicos ----

config(OwnerId) ->
    case np_db:row("SELECT owner_id, gateway, mp_token, static_key, static_name, static_city, pix_hold, webhook_token "
                   "FROM pix_settings WHERE owner_id = $1", [OwnerId]) of
        undefined -> #{<<"owner_id">> => OwnerId, <<"gateway">> => <<"none">>, <<"mp_token">> => <<>>,
                       <<"static_key">> => <<>>, <<"static_name">> => <<>>, <<"static_city">> => <<>>,
                       <<"pix_hold">> => true, <<"webhook_token">> => <<>>};
        C -> C
    end.

enabled(OwnerId) ->
    C = config(OwnerId),
    gw_valid(maps:get(<<"gateway">>, C)).

%% BR Code EMV (Pix copia-e-cola) com CRC16-CCITT-FALSE — usado pelo gateway static
emv(Key, Name, City, Txid, AmountCents) ->
    Mai = tlv(<<"26">>, [tlv(<<"00">>, <<"BR.GOV.BCB.PIX">>), tlv(<<"01">>, Key)]),
    Amt = tlv(<<"54">>, iolist_to_binary(io_lib:format("~.2f", [AmountCents / 100]))),
    L = [tlv(<<"00">>, <<"01">>), Mai, tlv(<<"52">>, <<"0000">>), tlv(<<"53">>, <<"986">>), Amt,
         tlv(<<"58">>, <<"BR">>), tlv(<<"59">>, nz(Name, <<"PAGADOR">>)), tlv(<<"60">>, nz(City, <<"BRASIL">>)),
         tlv(<<"62">>, [tlv(<<"05">>, Txid)])],
    Part = iolist_to_binary([iolist_to_binary(L), <<"6304">>]),
    <<Part/binary, (crc16(Part))/binary>>.

crc16(B) -> crc16(B, 16#FFFF).
crc16(<<>>, Acc) -> string:uppercase(np_util:bin(io_lib:format("~4.16.0b", [Acc])));
crc16(<<X, Rest/binary>>, Acc) -> crc16(Rest, crc_byte(Acc bxor X)).
crc_byte(A) -> crc_byte(A, 8).
crc_byte(A, 0) -> A;
crc_byte(A, N) -> crc_byte(case A band 16#8000 of 0 -> A bsl 1; _ -> (A bsl 1) bxor 16#1021 end, N - 1).

%% ---- internals ----

mp_req(Method, Url, Hdr, Body) ->
    application:ensure_all_started(inets),
    application:ensure_all_started(ssl),
    case httpc:request(Method, {Url, Hdr, "application/json", Body}, [{timeout, 15000}, {connect_timeout, 10000}],
                       [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, Resp}} -> {ok, try json:decode(Resp) catch _:_ -> #{} end};
        {ok, {{_, Code, _}, _, Resp}} -> {error, np_util:bin(["MP ", integer_to_list(Code), ": ", short(Resp)])};
        {error, E} -> {error, np_util:bin(["MP: ", io_lib:format("~p", [E])])}
    end.

short(B) when byte_size(B) > 200 -> binary:part(B, 0, 200);
short(B) -> B.

masks(C) -> C#{<<"mp_token">> => mask(maps:get(<<"mp_token">>, C))}.

mask(<<>>) -> <<>>;
mask(_) -> <<"********">>.

keep_masked(<<"********">>, Old) -> Old;
keep_masked(V, _) -> np_util:bin(V).

gw_valid(<<"mercadopago">>) -> true;
gw_valid(<<"static">>) -> true;
gw_valid(_) -> false.

gw(V) -> case gw_valid(V0 = np_util:bin(V)) of true -> V0; false -> <<"none">> end.

expires_at() ->
    np_util:bin(calendar:system_time_to_rfc3339(os:system_time(second) + ?CHARGE_TTL_MIN * 60, [{unit, second}, {offset, "Z"}])).

tlv(Id, V) when is_list(V) -> tlv(Id, iolist_to_binary(V));
tlv(Id, V) -> <<Id/binary, (byte_size(V)):2/binary, V/binary>>.

nz(<<>>, D) -> D;
nz(V, _) -> V.

name25(V) -> case byte_size(V) > 25 of true -> binary:part(V, 0, 25); false -> V end.
name15(V) -> case byte_size(V) > 15 of true -> binary:part(V, 0, 15); false -> V end.

short(V, Max) when is_binary(V) -> case byte_size(V) > Max of true -> binary:part(V, 0, Max); false -> V end;
short(_, _) -> <<>>.
