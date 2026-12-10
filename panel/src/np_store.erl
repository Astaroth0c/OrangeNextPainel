-module(np_store).
-export([admin/4, public_get/2, public_order/2]).

%% Loja self-service do OrangeNextPainel: uma página pública por revendedor (ou admin)
%% onde o cliente final escolhe um plano e recebe a linha na hora, debitando os
%% créditos do dono da loja. Os planos são pacotes do painel; a criação da linha e o
%% débito de créditos reusam np_reseller:create_line/3 (mesmo ledger de créditos).

-define(RATE_PER_MIN, 10).

%% ---- API pública (sem login): api/store/:slug e api/store/:slug/order ----

public_get(Slug, Req) ->
    case enabled_store(Slug) of
        undefined -> np_util:err(Req, 404, <<"Store not found">>);
        S ->
            {ok, PlansJ} = np_db:json("SELECT coalesce(json_agg(x ORDER BY x.credit_cost, x.name), '[]') FROM (SELECT id, name, duration_days, max_connections, "
                                      "credit_cost::float8 AS credit_cost FROM packages WHERE enabled AND NOT is_trial AND id = ANY($1::bigint[])) x",
                                      [plans(maps:get(<<"plan_ids">>, S))]),
            np_util:ok(Req, #{<<"slug">> => Slug, <<"name">> => store_name(S), <<"logo">> => maps:get(<<"logo">>, S, <<>>),
                              <<"message">> => maps:get(<<"message">>, S, <<>>), <<"plans">> => json:decode(PlansJ),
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
                            Cost = np_db:val("SELECT credit_cost::float8 FROM packages WHERE id = $1", [Pid]),
                            _ = np_db:q("INSERT INTO store_orders(owner_id, store_slug, plan_id, line_id, customer_name, customer_contact, cost, ip) "
                                        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
                                        [Oid, Slug, Pid, maps:get(<<"id">>, Line, null), Name, Contact, cost(Cost), Ip]),
                            np_util:ok(R, Line#{<<"public_url">> => np_reseller:own_base(Owner, R)});
                        {error, {biz, M}} -> np_util:err(R, 400, M);
                        {error, _} = E -> np_api:db_error(R, E);
                        _ -> np_util:err(R, 500, <<"internal_error">>)
                    end
            end
    end.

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
