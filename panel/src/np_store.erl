-module(np_store).
-export([admin/4, public_get/2, public_order/2, public_order_status/3, public_renew/2, public_trial/2, fulfill/1]).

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
            Oid = maps:get(<<"owner_id">>, S),
            {PlansJ, Priced} = plans_json(Oid, S),
            Trial = trial_pkg(),
            np_util:ok(Req, #{<<"slug">> => Slug, <<"name">> => store_name(S), <<"logo">> => maps:get(<<"logo">>, S, <<>>),
                              <<"brand_color">> => maps:get(<<"brand_color">>, S, <<>>),
                              <<"message">> => maps:get(<<"message">>, S, <<>>), <<"plans">> => json:decode(PlansJ),
                              <<"priced">> => Priced, <<"pix_enabled">> => np_pix:enabled(Oid),
                              <<"trial">> => Trial,
                              <<"public_url">> => np_util:public_base(Req)})
    end.

%% planos da vitrine: com preço (store_plans) quando o dono cadastrou, senão o modo legado em créditos
plans_json(Oid, S) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.price_cents, x.credit_cost, x.name), '[]') FROM (SELECT p.id, p.name, p.duration_days, p.max_connections, "
                         "p.credit_cost::float8 AS credit_cost, sp.price_cents FROM store_plans sp JOIN packages p ON p.id = sp.plan_id "
                         "WHERE sp.owner_id = $1 AND sp.active AND p.enabled AND NOT p.is_trial) x", [Oid]),
    case json:decode(J) of
        L when is_list(L), L =/= [] -> {J, true};
        _ ->
            CP = credit_price(maps:get(<<"credit_price_cents">>, S, 0)),
            {ok, J2} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.credit_cost, x.name), '[]') FROM (SELECT id, name, duration_days, max_connections, "
                                  "credit_cost::float8 AS credit_cost, "
                                  "CASE WHEN $2 > 0 THEN round(credit_cost::numeric * $2)::bigint ELSE 0 END AS price_cents "
                                  "FROM packages WHERE enabled AND NOT is_trial AND id = ANY($1::bigint[])) x",
                                  [plans(maps:get(<<"plan_ids">>, S)), CP]),
            {J2, CP > 0}
    end.

%% preço de venda do plano: preço explícito da loja; senão credit_cost × valor do crédito (modo crédito)
%% devolve {PrecoCents, ModoCredito, CustoEmCreditos}
price_of(Oid, Pid) ->
    case np_db:row("SELECT coalesce((SELECT price_cents FROM store_plans WHERE owner_id = $1 AND plan_id = $2 AND active), 0) AS explicit, "
                   "coalesce((SELECT credit_price_cents FROM store_settings WHERE owner_id = $1), 0) AS credit_price, "
                   "coalesce((SELECT credit_cost::float8 FROM packages WHERE id = $2), 0) AS credit_cost", [Oid, Pid]) of
        undefined -> {0, false, 0.0};
        R ->
            Expl = np_util:int(maps:get(<<"explicit">>, R, 0)),
            CP = np_util:int(maps:get(<<"credit_price">>, R, 0)),
            CC = case maps:get(<<"credit_cost">>, R, 0) of C when is_number(C) -> C * 1.0; _ -> 0.0 end,
            case Expl > 0 of
                true -> {Expl, false, 0.0};
                false when CP > 0, CC > 0 -> {round(CC * CP), true, CC};
                _ -> {0, false, 0.0}
            end
    end.

%% estoque do dono (modo crédito): admin não tem saldo (estoque infinito); revendedor precisa de créditos
stock_ok(Oid, CC) ->
    case np_db:row("SELECT role, credits::float8 AS credits FROM users WHERE id = $1", [Oid]) of
        #{<<"role">> := <<"reseller">>, <<"credits">> := C} when is_number(C) -> C >= CC;
        _ -> true
    end.

valid_plan(Oid, S, Pid) ->
    case np_db:val("SELECT count(*)::int FROM store_plans WHERE owner_id = $1 AND plan_id = $2 AND active", [Oid, Pid]) of
        N when is_integer(N), N > 0 -> true;
        _ ->
            PlanIds = plans(maps:get(<<"plan_ids">>, S)),
            is_list(PlanIds) andalso PlanIds =/= [] andalso lists:member(Pid, PlanIds)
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
            case valid_plan(Oid, S, Pid) of
                false -> np_util:err(R, 400, <<"Choose a valid plan">>);
                true ->
                    Name = limit(maps:get(<<"customer_name">>, B, <<>>), 80),
                    Contact = limit(maps:get(<<"customer_contact">>, B, <<>>), 120),
                    {Price, CreditMode, CC} = price_of(Oid, Pid),
                    case Price > 0 andalso np_pix:enabled(Oid)
                         andalso maps:get(<<"pix_hold">>, np_pix:config(Oid), true) of
                        true ->
                            case not CreditMode orelse stock_ok(Oid, CC) of
                                true -> pix_order(Slug, Oid, Pid, Price, Name, Contact, Ip, R);
                                false -> np_util:err(R, 503, <<"Este vendedor está sem estoque de acessos agora — fale com ele">>)
                            end;
                        false -> direct_order(Slug, Oid, S, Pid, Name, Contact, Ip, B, R)
                    end
            end
    end.

%% pedido com Pix: nada é criado nem debitado até o pagamento ser confirmado
pix_order(Slug, Oid, Pid, Price, Name, Contact, Ip, R) ->
    PlanName = np_db:val("SELECT name FROM packages WHERE id = $1", [Pid]),
    PName = np_util:bin(PlanName),
    Desc = <<"Loja ", Slug/binary, ": ", PName/binary>>,
    case np_db:cq("INSERT INTO store_orders(owner_id, store_slug, plan_id, line_id, customer_name, customer_contact, cost, ip, status, amount_cents) "
                  "VALUES ($1,$2,$3,0,$4,$5,0,$6,'pending',$7) RETURNING id",
                  [Oid, Slug, Pid, Name, Contact, Ip, Price]) of
        {ok, _, [{OrderId}]} ->
            case np_pix:charge_create(Oid, <<"store_order">>, OrderId, Price, Desc) of
                {ok, C} ->
                    np_util:ok(R, #{<<"order_id">> => OrderId, <<"status">> => <<"pending">>, <<"pix">> => true,
                                    <<"amount_cents">> => Price, <<"qr_payload">> => maps:get(<<"qr_payload">>, C, <<>>),
                                    <<"qr_base64">> => maps:get(<<"qr_base64">>, C, <<>>),
                                    <<"copy_paste">> => maps:get(<<"qr_payload">>, C, <<>>),
                                    <<"expires_at">> => maps:get(<<"expires_at">>, C, <<>>)});
                {error, M} ->
                    _ = np_db:q("UPDATE store_orders SET status = 'cancelled' WHERE id = $1", [OrderId]),
                    np_util:err(R, 502, M)
            end;
        E -> np_api:db_error(R, E)
    end.

%% fluxo original: linha criada na hora, créditos debitados imediatamente
direct_order(Slug, Oid, S, Pid, Name, Contact, Ip, B, R) ->
    PlanIds = plans(maps:get(<<"plan_ids">>, S)),
    Owner = owner_user(Oid),
    G = (np_reseller:grp(Owner))#{<<"package_ids">> => PlanIds},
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
    Color = color(maps:get(<<"brand_color">>, B, <<>>)),
    CP = credit_price(maps:get(<<"credit_price_cents">>, B, 0)),
    case np_db:q("INSERT INTO store_settings(owner_id, enabled, slug, name, logo, message, plan_ids, brand_color, credit_price_cents) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) "
                 "ON CONFLICT (owner_id) DO UPDATE SET enabled = $2, slug = $3, name = $4, logo = $5, message = $6, plan_ids = $7, brand_color = $8, credit_price_cents = $9",
                 [O, Enabled, Slug, Name, Logo, Msg, Plans, Color, CP]) of
        ok ->
            np_log:act(U, np_util:ip(R), <<"update">>, <<"store_settings">>, O, #{<<"slug">> => Slug}),
            np_util:ok(R, #{<<"store">> => store_of(O)});
        E -> np_api:db_error(R, E)
    end;
admin(<<"GET">>, [<<"orders">>], Req, U) ->
    O = maps:get(<<"id">>, U),
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.id DESC), '[]') FROM (SELECT o.id, o.customer_name, o.customer_contact, o.cost::float8 AS cost, o.ip, o.created_at, "
                         "o.store_slug, o.status, o.amount_cents, p.name AS plan_name, l.username AS line_username, l.id AS line_id FROM store_orders o "
                         "LEFT JOIN packages p ON p.id = o.plan_id LEFT JOIN lines l ON l.id = o.line_id "
                         "WHERE o.owner_id = $1 LIMIT 200) x", [O]),
    np_util:ok(Req, J);
admin(<<"GET">>, [<<"prices">>], Req, U) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.name), '[]') FROM (SELECT sp.id, sp.plan_id, sp.price_cents, sp.active, p.name FROM store_plans sp "
                         "JOIN packages p ON p.id = sp.plan_id WHERE sp.owner_id = $1) x", [maps:get(<<"id">>, U)]),
    np_util:ok(Req, J);
admin(<<"POST">>, [<<"prices">>], Req, U) ->
    {B, R} = np_util:body(Req),
    O = maps:get(<<"id">>, U),
    Pid = np_util:int(maps:get(<<"plan_id">>, B, 0), 0),
    Price = np_util:int(maps:get(<<"price_cents">>, B, 0), 0),
    Active = maps:get(<<"active">>, B, true) =:= true,
    case Pid =< 0 orelse Price < 0 of
        true -> np_util:err(R, 400, <<"Informe o plano e o preço em centavos (>= 0)">>);
        false ->
            case np_db:q("INSERT INTO store_plans(owner_id, plan_id, price_cents, active) VALUES ($1,$2,$3,$4) "
                         "ON CONFLICT (owner_id, plan_id) DO UPDATE SET price_cents = $3, active = $4", [O, Pid, Price, Active]) of
                ok -> np_log:act(U, np_util:ip(R), <<"update">>, <<"store_plans">>, Pid, #{price_cents => Price}), np_util:ok(R, #{<<"ok">> => true});
                E -> np_api:db_error(R, E)
            end
    end;
admin(<<"DELETE">>, [<<"prices">>, Id], Req, U) ->
    I = np_util:int(Id, 0),
    case np_db:q("DELETE FROM store_plans WHERE id = $1 AND owner_id = $2", [I, maps:get(<<"id">>, U)]) of
        ok -> np_util:ok(Req, #{<<"ok">> => true});
        E -> np_api:db_error(Req, E)
    end;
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

%% consulta pública do status de um pedido Pix (a vitrine faz polling a cada 3 s)
public_order_status(Slug, OrderId, Req) ->
    case np_db:val("SELECT count(*)::int FROM store_orders WHERE ip = $1 AND created_at > now() - interval '1 minute'", [np_util:ip(Req)]) of
        N when is_integer(N), N >= 30 -> np_util:err(Req, 429, <<"Too many requests">>);
        _ -> order_status(Slug, OrderId, Req)
    end.

order_status(Slug, OrderId, Req) ->
    O = np_util:int(OrderId, 0),
    case np_db:row("SELECT o.status, o.amount_cents, o.line_id, l.username, l.password FROM store_orders o "
                   "LEFT JOIN lines l ON l.id = o.line_id WHERE o.id = $1 AND o.store_slug = $2", [O, Slug]) of
        undefined -> np_util:err(Req, 404, <<"Order not found">>);  %% sem detalhes para pedidos de outro slug
        Or ->
            St = maps:get(<<"status">>, Or),
            Base = #{<<"status">> => St},
            case St of
                <<"created">> ->
                    Owner = np_db:val("SELECT owner_id FROM store_orders WHERE id = $1", [O]),
                    Url = case owner_user(Owner) of
                              undefined -> <<>>;
                              Ow -> np_reseller:own_base(Ow, Req)
                          end,
                    np_util:ok(Req, Base#{<<"username">> => maps:get(<<"username">>, Or, <<>>),
                                         <<"password">> => maps:get(<<"password">>, Or, <<>>),
                                         <<"public_url">> => Url});
                _ -> np_util:ok(Req, Base)
            end
    end.

%% efeito do pagamento confirmado (chamado por np_pix:mark_paid/1): cria a linha agora
fulfill(OrderId) ->
    case np_db:row("SELECT id, owner_id, store_slug, plan_id, customer_name, customer_contact, cost FROM store_orders "
                   "WHERE id = $1 AND status = 'pending'", [OrderId]) of
        undefined -> ok;
        O ->
            Oid = maps:get(<<"owner_id">>, O),
            Pid = maps:get(<<"plan_id">>, O),
            S = case np_db:row("SELECT plan_ids FROM store_settings WHERE owner_id = $1", [Oid]) of
                    undefined -> #{<<"plan_ids">> => []};
                    SS -> SS
                end,
            PlanIds = plans(maps:get(<<"plan_ids">>, S)),
            case valid_plan(Oid, S, Pid) of
                false ->
                    _ = np_db:q("UPDATE store_orders SET status = 'cancelled' WHERE id = $1", [OrderId]),
                    np_log:act(system, <<"pix">>, <<"fulfill_rejected">>, <<"store_order">>, OrderId, #{reason => <<"plan removed from the store">>});
                true ->
                    {_P, CreditMode, CC} = price_of(Oid, Pid),
                    case CreditMode andalso not stock_ok(Oid, CC) of
                        true ->
                            _ = np_db:q("UPDATE store_orders SET status = 'cancelled' WHERE id = $1", [OrderId]),
                            np_log:act(system, <<"pix">>, <<"fulfill_out_of_stock">>, <<"store_order">>, OrderId,
                                       #{detail => <<"pagamento recebido sem estoque de créditos — repasse o acesso ou devolva">>}),
                            notify_out_of_stock(Oid, maps:get(<<"customer_name">>, O, <<>>));
                        false ->
                    Owner = owner_user(Oid),
                    G = (np_reseller:grp(Owner))#{<<"package_ids">> => lists:usort([Pid | PlanIds])},
                    Name = maps:get(<<"customer_name">>, O, <<>>),
                    Contact = maps:get(<<"customer_contact">>, O, <<>>),
                    Notes = <<"Loja: ", Name/binary, (sep(Contact))/binary>>,
                    case np_reseller:create_line(Owner, G, #{<<"package_id">> => Pid, <<"notes">> => Notes}) of
                        {ok, Line} ->
                            _ = np_db:q("UPDATE store_orders SET status = 'created', line_id = $2, paid_at = now() WHERE id = $1",
                                        [OrderId, maps:get(<<"id">>, Line, null)]),
                            notify_order(maps:get(<<"store_slug">>, O, <<>>), Name, Pid, cost(maps:get(<<"cost">>, O, 0.0)), Line),
                            np_log:act(system, <<"pix">>, <<"fulfilled">>, <<"store_order">>, OrderId, #{line => maps:get(<<"username">>, Line, <<>>)});
                        {error, {biz, M}} ->
                            _ = np_db:q("UPDATE store_orders SET status = 'cancelled' WHERE id = $1", [OrderId]),
                            np_log:act(system, <<"pix">>, <<"fulfill_failed">>, <<"store_order">>, OrderId, #{error => M});
                        {error, E} ->
                            np_log:act(system, <<"pix">>, <<"fulfill_failed">>, <<"store_order">>, OrderId, #{error => np_util:bin(io_lib:format("~p", [E]))})
                    end
                    end
            end
    end.

%% pagamento caiu e o dono está sem créditos: avisa com força total no Telegram
notify_out_of_stock(_Oid, Customer) ->
    spawn(fun() ->
              try
                  Html = <<"<b>🚨 Venda paga sem estoque</b>\nCliente <b>", Customer/binary, "</b> pagou o Pix, mas seu saldo de créditos não cobre o pacote.\n"
                           "Credite o saldo (ou devolva o pagamento) e crie a linha — veja em Loja → Pedidos.">>,
                  C = np_telegram:config(),
                  _ = np_telegram:ready(C) andalso np_telegram:deliver(C, Html, <<"store_order">>),
                  np_notify:fire(<<"store_out_of_stock">>, Html, #{<<"customer">> => Customer})
              catch _:_ -> ok
              end
          end).

owner_of_store(Slug) -> np_db:val("SELECT owner_id FROM store_settings WHERE slug = $1", [np_util:bin(Slug)]).

%% ---- helpers ----

enabled_store(Slug) when is_binary(Slug), byte_size(Slug) > 0 ->
    np_db:row("SELECT owner_id, enabled, slug, name, logo, message, plan_ids, brand_color, credit_price_cents FROM store_settings WHERE slug = $1 AND enabled", [Slug]);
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

%% valor do crédito em centavos (0 = desligado; sem preço próprio, o pacote sai por credit_cost × valor)
credit_price(V) ->
    case np_util:int(V, 0) of
        N when is_integer(N), N >= 0, N =< 10000000 -> N;
        _ -> 0
    end.

%% cor da marca (white-label): só aceita #RGB ou #RRGGBB — nada de HTML livre
color(V) ->
    case re:run(np_util:bin(V), "^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$", [{capture, none}]) of
        match -> np_util:bin(V);
        _ -> <<>>
    end.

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
notify_order(Slug, Name, _Pid, Cost, Line) ->
    spawn(fun() ->
              try
                  Msg = <<"<b>🛒 Pedido na loja</b>\nLoja: ", (np_telegram:esc(np_util:bin(Slug)))/binary,
                          "\nCliente: ", (np_telegram:esc(np_util:bin(Name)))/binary,
                          "\nCréditos: ", (np_util:bin(float_to_list(Cost, [{decimals, 2}, compact])))/binary>>,
                  C = np_telegram:config(),
                  _ = np_telegram:ready(C) andalso np_telegram:deliver(C, Msg, <<"store_order">>),
                  np_notify:fire(<<"store_order">>, Msg, #{<<"store">> => np_util:bin(Slug), <<"customer">> => np_util:bin(Name),
                                                           <<"credits">> => Cost, <<"line">> => maps:get(<<"username">>, Line, <<>>)}),
                  np_notify:low_stock(owner_of_store(Slug))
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
    case np_db:row("SELECT owner_id, enabled, slug, name, logo, message, plan_ids, brand_color, credit_price_cents FROM store_settings WHERE owner_id = $1", [O]) of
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
