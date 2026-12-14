-module(np_store).
-export([admin/4, public_get/2, public_order/2, public_renew/2, public_trial/2]).

%% Loja self-service do OrangeNextPainel: uma página pública por revendedor (ou admin)
%% onde o cliente final escolhe um plano e recebe a linha na hora, debitando os
%% créditos do dono da loja. Os planos são pacotes do painel; a criação da linha e o
%% débito de créditos reusam np_reseller:create_line/3 (mesmo ledger de créditos).
%% Renovação: o cliente informa o usuário/senha da linha e recebe a extensão do prazo.
%% Trial: plano de teste grátis (pacote is_trial), limitado por IP por dia.

-define(RATE_PER_MIN, 10).
-define(TRIAL_PER_DAY, 3).

%% ---- API pública (sem login): api/store/:slug e api/store/:slug/order ----

public_get(Slug, Req) ->
    case enabled_store(Slug) of
        undefined -> np_util:err(Req, 404, <<"Store not found">>);
        S ->
            {ok, PlansJ} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.credit_cost, x.name), '[]') FROM (SELECT id, name, duration_days, max_connections, "
                                      "credit_cost::float8 AS credit_cost FROM packages WHERE enabled AND NOT is_trial AND id = ANY($1::bigint[])) x",
                                      [plans(maps:get(<<"plan_ids">>, S))]),
            Trial = trial_pkg(),
            np_util:ok(Req, #{<<"slug">> => Slug, <<"name">> => store_name(S), <<"logo">> => maps:get(<<"logo">>, S, <<>>),
                              <<"message">> => maps:get(<<"message">>, S, <<>>), <<"plans">> => json:decode(PlansJ),
                              <<"trial">> => Trial,
                              <<"public_url">> => np_util:public_base(Req)})
    end.

public_order(Slug, Req) ->
    {B, R} = np_util:body(Req),
    Ip = np_util:ip(Req),
    case np_db:val("SELECT count(*)::int FROM store_orders WHERE ip = $1 AND created_at > now() - interval '1 minute'", [Ip]) of
        N when is_integer(N), N >= ?RATE_PER_MIN -> np_util:err(R, 429, <<"Too many orders: try again in a minute">>);
        _ -> order(Slug, B, R, Ip)
    end.

order(Slug, B, R, Ip) ->
    case enabled_store(Slug) of
        undefined -> np_util:err(R, 404, <<"Store not found">>);
        S ->
            Oid = maps:get(<<"owner_id">>, S),
            Pid = np_util:int(maps:get(<<"plan_id">>, B, 0), 0),
            PlanIds = plans(maps:get(<<"plan_ids">>, S)),
            case is_list(PlanIds) andalso PlanIds =/= [] andalso lists:member(Pid, PlanIds) of
                false -> np_util:err(R, 400, <<"Choose a valid plan">>);
                true ->
                    Owner = owner_user(Oid),
                    G = (np_reseller:grp(Owner))#{<<"package_ids">> => PlanIds},
                    Name = limit(maps:get(<<"customer_name">>, B, <<>>), 80),
                    Contact = limit(maps:get(<<"customer_contact">>, B, <<>>), 120),
                    Notes = <<"Loja: ", Name/binary, (sep(Contact))/binary>>,
                    case np_reseller:create_line(Owner, G, #{<<"package_id">> => Pid, <<"notes">> => Notes}) of
                        {ok, Line} ->
                            Cost0 = np_db:val("SELECT credit_cost::float8 FROM packages WHERE id = $1", [Pid]),
                            {Cost, CouponMsg} = apply_coupon(Oid, maps:get(<<"coupon">>, B, <<>>), cost(Cost0)),
                            _ = np_db:q("INSERT INTO store_orders(owner_id, store_slug, plan_id, line_id, customer_name, customer_contact, cost, ip) "
                                        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
                                        [Oid, Slug, Pid, maps:get(<<"id">>, Line, null), Name, Contact, Cost, Ip]),
                            notify_order(Slug, Name, Pid, Cost, Line),
                            Resp = Line#{<<"public_url">> => np_reseller:own_base(Owner, R)},
                            case CouponMsg of
                                <<>> -> np_util:ok(R, Resp);
                                Msg -> np_util:ok(R, Resp#{<<"coupon">> => Msg})
                            end;
                        {error, {biz, M}} -> np_util:err(R, 400, M);
                        {error, _} = E -> np_api:db_error(R, E);
                        _ -> np_util:err(R, 500, <<"internal_error">>)
                    end
            end
    end.

%% pedido público de renovação: usuário e senha da linha + plano; estende o prazo debitando o dono da loja
public_renew(Slug, Req) ->
    {B, R} = np_util:body(Req),
    Ip = np_util:ip(Req),
    case np_db:val("SELECT count(*)::int FROM store_orders WHERE ip = $1 AND created_at > now() - interval '1 minute'", [Ip]) of
        N when is_integer(N), N >= ?RATE_PER_MIN -> np_util:err(R, 429, <<"Too many requests: try again in a minute">>);
        _ -> renew(Slug, B, R)
    end.

renew(Slug, B, R) ->
    case enabled_store(Slug) of
        undefined -> np_util:err(R, 404, <<"Store not found">>);
        S ->
            Oid = maps:get(<<"owner_id">>, S),
            User = limit(maps:get(<<"username">>, B, <<>>), 80),
            Pass = limit(maps:get(<<"password">>, B, <<>>), 80),
            Pid = np_util:int(maps:get(<<"plan_id">>, B, 0), 0),
            PlanIds = plans(maps:get(<<"plan_ids">>, S)),
            Line = np_db:row("SELECT id, owner_id FROM lines WHERE username = $1 AND password = $2 AND enabled", [User, Pass]),
            case is_list(PlanIds) andalso PlanIds =/= [] andalso lists:member(Pid, PlanIds)
                 andalso Line =/= undefined andalso maps:get(<<"owner_id">>, Line) =:= Oid of
                false -> np_util:err(R, 400, <<"Dados inválidos: confira usuário, senha e plano escolhido">>);
                true ->
                    Owner = owner_user(Oid),
                    G = (np_reseller:grp(Owner))#{<<"package_ids">> => PlanIds},
                    case np_reseller:extend_line(Owner, G, maps:get(<<"id">>, Line), Pid) of
                        {ok, L} ->
                            Cost = np_db:val("SELECT credit_cost::float8 FROM packages WHERE id = $1", [Pid]),
                            _ = np_db:q("INSERT INTO store_orders(owner_id, store_slug, plan_id, line_id, customer_name, customer_contact, cost, ip) "
                                        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
                                        [Oid, Slug, Pid, maps:get(<<"id">>, Line), User, <<"renovação pela loja">>, cost(Cost), np_util:ip(R)]),
                            notify_order(Slug, User, Pid, cost(Cost), L),
                            np_util:ok(R, L#{<<"renewed">> => true});
                        {error, {biz, M}} -> np_util:err(R, 400, M);
                        {error, _} = E -> np_api:db_error(R, E);
                        _ -> np_util:err(R, 500, <<"internal_error">>)
                    end
            end
    end.

%% pedido público de teste grátis: 1 pacote is_trial, limitado por IP por dia
public_trial(Slug, Req) ->
    {B, R} = np_util:body(Req),
    Ip = np_util:ip(Req),
    case np_db:val("SELECT count(*)::int FROM store_orders WHERE ip = $1 AND cost = 0 AND created_at > now() - interval '1 day'", [Ip]) of
        N when is_integer(N), N >= ?TRIAL_PER_DAY -> np_util:err(R, 429, <<"Test limit reached: try again tomorrow">>);
        _ -> trial(Slug, B, R, Ip)
    end.

trial(Slug, B, R, Ip) ->
    case {enabled_store(Slug), trial_pkg()} of
        {undefined, _} -> np_util:err(R, 404, <<"Store not found">>);
        {_, null} -> np_util:err(R, 400, <<"This store does not offer a free trial">>);
        {S, T} ->
            Oid = maps:get(<<"owner_id">>, S),
            Tid = maps:get(<<"id">>, T),
            Owner = owner_user(Oid),
            G = (np_reseller:grp(Owner))#{<<"package_ids">> => [Tid]},
            Name = limit(maps:get(<<"customer_name">>, B, <<>>), 80),
            Contact = limit(maps:get(<<"customer_contact">>, B, <<>>), 120),
            Notes = <<"Loja (teste): ", Name/binary, (sep(Contact))/binary>>,
            case np_reseller:create_line(Owner, G, #{<<"package_id">> => Tid, <<"notes">> => Notes}) of
                {ok, Line} ->
                    _ = np_db:q("INSERT INTO store_orders(owner_id, store_slug, plan_id, line_id, customer_name, customer_contact, cost, ip) "
                                "VALUES ($1,$2,$3,$4,$5,$6,0,$7)",
                                [Oid, Slug, Tid, maps:get(<<"id">>, Line, null), Name, Contact, Ip]),
                    notify_order(Slug, <<"(teste grátis) ", Name/binary>>, Tid, 0.0, Line),
                    np_util:ok(R, Line#{<<"public_url">> => np_reseller:own_base(Owner, R)});
                {error, {biz, M}} -> np_util:err(R, 400, M);
                {error, _} = E -> np_api:db_error(R, E);
                _ -> np_util:err(R, 500, <<"internal_error">>)
            end
    end.

%% pacote de teste grátis habilitado (is_trial), se houver
trial_pkg() ->
    np_db:row("SELECT id, name, trial_hours, max_connections FROM packages WHERE enabled AND is_trial ORDER BY id LIMIT 1",
              []).

%% ---- API autenticada (admin: api/admin/store/..., revendedor: api/reseller/store/...) ----

admin(<<"GET">>, [<<"settings">>], Req, U) ->
    O = owner(U),
    np_util:ok(Req, #{<<"store">> => store_of(O), <<"base">> => np_util:public_base(Req)});
admin(<<"POST">>, [<<"settings">>], Req, U) ->
    {B, R} = np_util:body(Req),
    O = owner(U),
    Enabled = maps:get(<<"enabled">>, B, false) =:= true,
    Slug = slug(maps:get(<<"slug">>, B, <<>>), O),
    Name = np_util:bin(maps:get(<<"name">>, B, <<>>)),
    Logo = np_util:bin(maps:get(<<"logo">>, B, <<>>)),
    Msg = np_util:bin(maps:get(<<"message">>, B, <<>>)),
    Plans = plans(maps:get(<<"plan_ids">>, B, [])),
    case np_db:q("INSERT INTO store_settings(owner_id, enabled, slug, name, logo, message, plan_ids) VALUES ($1,$2,$3,$4,$5,$6,$7) "
                 "ON CONFLICT (owner_id) DO UPDATE SET enabled = $2, slug = $3, name = $4, logo = $5, message = $6, plan_ids = $7",
                 [O, Enabled, Slug, Name, Logo, Msg, Plans]) of
        ok ->
            np_log:act(U, np_util:ip(R), <<"update">>, <<"store_settings">>, O, #{<<"slug">> => Slug}),
            np_util:ok(R, #{<<"store">> => store_of(O)});
        E -> np_api:db_error(R, E)
    end;
admin(<<"GET">>, [<<"orders">>], Req, U) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.id DESC), '[]') FROM (SELECT o.id, o.customer_name, o.customer_contact, o.cost::float8 AS cost, o.ip, o.created_at, "
                         "o.store_slug, p.name AS plan_name, l.username AS line_username, l.id AS line_id FROM store_orders o "
                         "LEFT JOIN packages p ON p.id = o.plan_id LEFT JOIN lines l ON l.id = o.line_id "
                         "WHERE o.owner_id = $1 LIMIT 200) x", [owner(U)]),
    np_util:ok(Req, J);
admin(<<"GET">>, [<<"plans">>], Req, _U) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.credit_cost, x.name), '[]') FROM (SELECT id, name, duration_days, trial_hours, max_connections, "
                         "credit_cost::float8 AS credit_cost FROM packages WHERE enabled AND NOT is_trial) x", []),
    np_util:ok(Req, J);
admin(<<"GET">>, [<<"report">>], Req, U) ->
    O = owner(U),
    Q = fun(Sql) -> {ok, J} = np_db:json(Sql, [O]), J end,
    Totals = Q("SELECT coalesce(json_object_agg(k, v), '{}'::jsonb) FROM (SELECT 'orders' AS k, count(*)::int AS v FROM store_orders WHERE owner_id = $1 "
               "UNION ALL SELECT 'today', count(*)::int FROM store_orders WHERE owner_id = $1 AND created_at > current_date "
               "UNION ALL SELECT 'd7', count(*)::int FROM store_orders WHERE owner_id = $1 AND created_at > now() - interval '7 days' "
               "UNION ALL SELECT 'd30', count(*)::int FROM store_orders WHERE owner_id = $1 AND created_at > now() - interval '30 days' "
               "UNION ALL SELECT 'credits', coalesce(sum(cost), 0)::float8 FROM store_orders WHERE owner_id = $1 "
               "UNION ALL SELECT 'credits_today', coalesce(sum(cost), 0)::float8 FROM store_orders WHERE owner_id = $1 AND created_at > current_date "
               "UNION ALL SELECT 'credits_d7', coalesce(sum(cost), 0)::float8 FROM store_orders WHERE owner_id = $1 AND created_at > now() - interval '7 days' "
               "UNION ALL SELECT 'credits_d30', coalesce(sum(cost), 0)::float8 FROM store_orders WHERE owner_id = $1 AND created_at > now() - interval '30 days') x"),
    ByPlan = Q("SELECT coalesce(json_agg(x ORDER BY x.orders DESC), '[]') FROM (SELECT p.name AS plan, count(*)::int AS orders, coalesce(sum(o.cost), 0)::float8 AS credits "
               "FROM store_orders o LEFT JOIN packages p ON p.id = o.plan_id WHERE o.owner_id = $1 GROUP BY p.name) x"),
    np_util:ok(Req, #{<<"totals">> => json:decode(Totals), <<"by_plan">> => json:decode(ByPlan)});
admin(<<"GET">>, [<<"coupons">>], Req, U) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.id DESC), '[]') FROM (SELECT id, code, percent, active, max_uses, uses, expires_at FROM store_coupons WHERE owner_id = $1) x", [owner(U)]),
    np_util:ok(Req, J);
admin(<<"POST">>, [<<"coupons">>], Req, U) ->
    {B, R} = np_util:body(Req),
    O = owner(U),
    Code = coupon_code(maps:get(<<"code">>, B, <<>>)),
    Percent = np_util:int(maps:get(<<"percent">>, B, 0), 0),
    MaxUses = np_util:int(maps:get(<<"max_uses">>, B, 0), 0),
    Expires = maps:get(<<"expires_at">>, B, null),
    case Code =:= <<>> orelse Percent < 1 orelse Percent > 100 of
        true -> np_util:err(R, 400, <<"Informe um código e um percentual entre 1 e 100">>);
        false ->
            case np_db:q("INSERT INTO store_coupons(owner_id, code, percent, max_uses, expires_at) VALUES ($1,$2,$3,$4,$5)",
                         [O, Code, Percent, MaxUses, Expires]) of
                ok -> np_log:act(U, np_util:ip(R), <<"create">>, <<"store_coupons">>, null, #{code => Code}), np_util:ok(R, #{<<"ok">> => true});
                E -> np_api:db_error(R, E)
            end
    end;
admin(<<"DELETE">>, [<<"coupons">>, Id], Req, U) ->
    I = np_util:int(Id, 0),
    case np_db:q("DELETE FROM store_coupons WHERE id = $1 AND owner_id = $2", [I, owner(U)]) of
        ok -> np_log:act(U, np_util:ip(Req), <<"delete">>, <<"store_coupons">>, I, #{}), np_util:ok(Req, #{<<"ok">> => true});
        E -> np_api:db_error(Req, E)
    end;
admin(_, _, Req, _U) -> np_util:err(Req, 404, <<"Not found">>).

%% ---- helpers ----

enabled_store(Slug) when is_binary(Slug), byte_size(Slug) > 0 ->
    np_db:row("SELECT owner_id, enabled, slug, name, logo, message, plan_ids FROM store_settings WHERE slug = $1 AND enabled", [Slug]);
enabled_store(_) -> undefined.

store_name(S) ->
    case maps:get(<<"name">>, S, <<>>) of
        <<>> -> <<>>;  %% a interface mostra o nome padrão do painel
        N -> N
    end.

owner_user(Id) ->
    np_db:row("SELECT u.id, u.username, u.role, u.credits::float8 AS credits, u.group_id, u.parent_id, g.name AS group_name, u.can_set_forced_country, "
              "coalesce(g.permissions, '{}') AS permissions, EXISTS (SELECT 1 FROM users c WHERE c.parent_id = u.id) AS has_children "
              "FROM users u LEFT JOIN member_groups g ON g.id = u.group_id WHERE u.id = $1 AND u.enabled", [Id]).

plans(L) when is_list(L) -> [np_util:int(P, 0) || P <- L];
plans(_) -> [].

cost(C) when is_float(C) -> C;
cost(C) when is_integer(C) -> float(C);
cost(_) -> 0.0.

sep(<<>>) -> <<>>;
sep(C) -> <<" · ", C/binary>>.

limit(V, Max) when is_binary(V) ->
    case byte_size(V) > Max of true -> binary:part(V, 0, Max); false -> V end;
limit(_, _) -> <<>>.

owner(U) -> maps:get(<<"id">>, U).

%% cupom de desconto: ativo, dentro do prazo e do limite de usos; retorna {custo_final, msg}
apply_coupon(_Oid, <<>>, Cost) -> {Cost, <<>>};
apply_coupon(Oid, Code0, Cost) ->
    Code = coupon_code(Code0),
    case np_db:row("SELECT id, percent, max_uses, uses, expires_at, active FROM store_coupons WHERE owner_id = $1 AND code = $2", [Oid, Code]) of
        undefined -> {Cost, <<"cupom não encontrado">>};
        C ->
            ExpiresOk = case maps:get(<<"expires_at">>, C) of
                            null -> true;
                            E when is_binary(E) -> byte_size(E) >= 10 andalso E > iso_date();
                            _ -> true
                        end,
            UsesOk = case maps:get(<<"max_uses">>, C) of 0 -> true; M when is_integer(M) -> maps:get(<<"uses">>, C, 0) < M end,
            case maps:get(<<"active">>, C) =:= true andalso ExpiresOk andalso UsesOk of
                false -> {Cost, <<"cupom inválido ou expirado">>};
                true ->
                    Pct = np_util:int(maps:get(<<"percent">>, C, 0), 0),
                    Final = cost(Cost - Cost * Pct / 100),
                    _ = np_db:q("UPDATE store_coupons SET uses = uses + 1 WHERE id = $1", [maps:get(<<"id">>, C)]),
                    {Final, <<"cupom aplicado: -", (integer_to_binary(Pct))/binary, "%">>}
            end
    end.

%% aviso de pedido novo nos chats configurados do Telegram (só se o bot estiver ligado)
notify_order(Slug, Name, _Pid, Cost, _Line) ->
    spawn(fun() ->
              try
                  C = np_telegram:config(),
                  case np_telegram:ready(C) of
                      true ->
                          Msg = <<"<b>🛒 Pedido na loja</b>\nLoja: ", (np_telegram:esc(np_util:bin(Slug)))/binary,
                                 "\nCliente: ", (np_telegram:esc(np_util:bin(Name)))/binary,
                                 "\nCréditos: ", (np_util:bin(float_to_list(Cost, [{decimals, 2}, compact])))/binary>>,
                          np_telegram:deliver(C, Msg, <<"store_order">>);
                      false -> ok
                  end
              catch _:_ -> ok
              end
          end),
    ok.

iso_date() ->
    {{Y, M, D}, _} = calendar:universal_time(),
    np_util:bin(io_lib:format("~4..0B-~2..0B-~2..0BT00:00:00Z", [Y, M, D])).

coupon_code(C) when is_binary(C) ->
    Up = string:uppercase(string:trim(C)),
    Keep = << <<X>> || <<X>> <= Up, (X >= $A andalso X =< $Z) orelse (X >= $0 andalso X =< $9) orelse X =:= $- orelse X =:= $_ >>,
    case byte_size(Keep) > 24 of true -> binary:part(Keep, 0, 24); false -> Keep end;
coupon_code(_) -> <<>>.

store_of(O) ->
    case np_db:row("SELECT owner_id, enabled, slug, name, logo, message, plan_ids FROM store_settings WHERE owner_id = $1", [O]) of
        undefined -> #{<<"owner_id">> => O, <<"enabled">> => false, <<"slug">> => <<>>, <<"name">> => <<>>, <<"logo">> => <<>>, <<"message">> => <<>>, <<"plan_ids">> => []};
        S -> S
    end.

slug(S, O) when is_binary(S) ->
    Clean = string:lowercase(S),
    Keep = << <<C/utf8>> || <<C/utf8>> <= Clean, (C >= $a andalso C =< $z) orelse (C >= $0 andalso C =< $9) orelse C =:= $- >>,
    Dashed = strip(Keep),
    case byte_size(Dashed) >= 3 andalso byte_size(Dashed) =< 40 of
        true -> Dashed;
        false -> <<"loja-", (integer_to_binary(O))/binary>>
    end;
slug(_, O) -> <<"loja-", (integer_to_binary(O))/binary>>.

strip(<<$-, R/binary>>) -> strip(R);
strip(S) ->
    case lists:reverse(binary_to_list(S)) of
        [$- | R] -> strip(list_to_binary(lists:reverse(R)));
        _ -> S
    end.
