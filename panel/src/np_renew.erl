-module(np_renew).
-export([exp_sql/2, bq_sql/1, quote/3, update/4, admin_pkg/1, admin_quote/2, admin_extend/2]).

%% Renew a line with a package (admin, resellers, mass edit). The days left are carried over only when the package
%% keeps the line's connection count: going from 1 to 2 connections (or back) starts the new period today.

%% new expiry; t = the line before the change, M = package connections, D = package days
exp_sql(M, D) ->
    ["(CASE WHEN t.max_connections IS DISTINCT FROM ", M, "::int THEN now() ELSE greatest(now(), coalesce(t.expires_at, now())) END"
     " + make_interval(days => ", D, "::int))"].

%% the line keeps the bouquets it had that are in the new package (in its own order); none of them: the package's
bq_sql(Bq) ->
    ["coalesce((SELECT array_agg(x ORDER BY o) FROM unnest(t.bouquet_ids) WITH ORDINALITY AS u(x, o) WHERE x = ANY(", Bq, "::bigint[])), ",
     Bq, "::bigint[])"].

scope(all, _) -> {"", []};
scope({tree, Uid}, N) -> {[" AND t.owner_id IN (SELECT id FROM np_tree($", integer_to_list(N), "))"], [Uid]}.

%% what a renewal would do, before paying for it
quote(Id, Scope, {Days, MaxC}) ->
    {W, P} = scope(Scope, 4),
    {ok, J} = np_db:json(["SELECT json_build_object('username', t.username, 'package_id', t.package_id, 'current_expires_at', t.expires_at, "
                          "'conn_from', t.max_connections, 'conn_to', $2::int, 'days', $3::int, 'new_expires_at', ", exp_sql("$2", "$3"), ", "
                          "'days_left', CASE WHEN t.expires_at > now() THEN floor(extract(epoch FROM t.expires_at - now()) / 86400)::int ELSE 0 END, "
                          "'hours_left', CASE WHEN t.expires_at > now() THEN floor(extract(epoch FROM t.expires_at - now()) / 3600)::int ELSE 0 END) "
                          "FROM lines t WHERE t.id = $1", W], [Id, MaxC, Days | P]),
    case json:decode(J) of
        null -> {error, 404, <<"Line not found">>};
        #{<<"conn_from">> := From, <<"days_left">> := L} = Q ->
            Same = From =:= MaxC,
            {ok, Q#{<<"carried">> => Same, <<"lost_days">> => case Same of true -> 0; false -> L end}}
    end.

%% inside a transaction
update(C, Id, Scope, {Pid, Days, MaxC, Bq, Fmts}) ->
    {W, P} = scope(Scope, 7),
    np_db:cq(C, ["UPDATE lines t SET expires_at = ", exp_sql("$3", "$2"), ", package_id = $4, max_connections = $3, bouquet_ids = ", bq_sql("$5"),
                 ", allowed_formats = $6, is_trial = false, "
                 "forced_country = coalesce(nullif((SELECT p.forced_country FROM packages p WHERE p.id = $4), ''), t.forced_country) WHERE t.id = $1", W, " RETURNING t.username, to_jsonb(t.*)"],
             [Id, Days, MaxC, Pid, Bq, Fmts | P]).

admin_pkg(Pid) ->
    case np_db:row("SELECT id, name, is_trial, duration_days, max_connections, bouquet_ids, allowed_formats FROM packages WHERE id = $1 AND enabled", [Pid]) of
        undefined -> {error, <<"Please choose a valid package">>};
        #{<<"is_trial">> := true} -> {error, <<"A trial package cannot be used to extend">>};
        P -> {ok, P}
    end.

admin_quote(Id, Pid) ->
    case admin_pkg(Pid) of
        {ok, #{<<"duration_days">> := D, <<"max_connections">> := M, <<"name">> := N}} ->
            case quote(Id, all, {D, M}) of
                {ok, Q} -> {ok, Q#{<<"package_name">> => N}};
                E -> E
            end;
        E -> E
    end.

%% admin renewal: no credits involved
admin_extend(Id, Pid) ->
    case admin_pkg(Pid) of
        {ok, #{<<"duration_days">> := D, <<"max_connections">> := M, <<"bouquet_ids">> := Bq, <<"allowed_formats">> := F}} ->
            case np_db:tx(fun(C) -> update(C, Id, all, {Pid, D, M, Bq, F}) end) of
                {ok, 1, _, [{_, J}]} -> {ok, json:decode(J)};
                {error, _} = E -> E;
                _ -> {error, 404, <<"Line not found">>}
            end;
        E -> E
    end.
