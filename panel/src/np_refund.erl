-module(np_refund).
-export([quote/2, refund/3]).

%% Refund & delete, like our XC_VM module: credits paid minus one credit per started month; the line is deleted and the
%% credits go back to the line's owner. Only for paid, unexpired lines, within refund_days (default 30) of the last purchase.
-define(Q, "SELECT row_to_json(x) FROM (SELECT l.id, l.username, l.owner_id, l.is_trial, l.expires_at, l.created_at, "
           "coalesce(sum(-c.delta) FILTER (WHERE c.delta < 0), 0)::float8 AS paid, max(c.created_at) FILTER (WHERE c.delta < 0) AS last_buy, "
           "greatest(1, ceil(extract(epoch FROM now() - l.created_at) / 2592000))::int AS used, "
           "(l.expires_at IS NOT NULL AND l.expires_at <= now()) AS expired, "
           "coalesce(max(c.created_at) FILTER (WHERE c.delta < 0) > now() - make_interval(days => $3), false) AS in_time "
           "FROM lines l LEFT JOIN credit_ledger c ON c.line_id = l.id AND c.reseller_id = l.owner_id "
           "WHERE l.id = $1 AND ($2::bigint IS NULL OR l.owner_id IN (SELECT id FROM np_tree($2))) GROUP BY l.id) x").

days() -> max(1, np_util:si(<<"refund_days">>, 30)).

%% Who: null (admin, every line) or a reseller id (its branch only)
quote(Id, Who) ->
    case np_db:json(?Q, [Id, Who, days()]) of
        {ok, <<"null">>} -> {error, 404, <<"Line not found">>};
        {ok, J} -> check(json:decode(J))
    end.

check(#{<<"is_trial">> := true}) -> {error, 400, <<"Trial lines cannot be refunded">>};
check(#{<<"expired">> := true}) -> {error, 400, <<"This line has already expired">>};
check(#{<<"paid">> := P}) when P =< 0 -> {error, 400, <<"No credits were paid for this line">>};
check(#{<<"in_time">> := false}) ->
    {error, 400, <<"Refunds are only possible within ", (integer_to_binary(days()))/binary, " days of the purchase">>};
check(L = #{<<"paid">> := P, <<"used">> := U}) ->
    {ok, maps:remove(<<"in_time">>, L#{<<"refund">> => max(0.0, P - U), <<"days">> => days()})}.

refund(Id, Who, Actor) ->
    R = np_db:tx(fun(C) ->
        {ok, _, _} = np_db:cq(C, "SELECT id FROM lines WHERE id = $1 FOR UPDATE", [Id]),
        J = case np_db:cq(C, ?Q, [Id, Who, days()]) of {ok, _, [{X}]} -> X; _ -> null end,
        case J of
            null -> {error, 404, <<"Line not found">>};
            _ ->
                case check(json:decode(J)) of
                    {ok, Q = #{<<"owner_id">> := Owner, <<"username">> := Name, <<"refund">> := Amt, <<"used">> := Used, <<"paid">> := Paid}} ->
                        Why = <<"Refund line ", Name/binary, " (", (num(Paid))/binary, " paid, ", (integer_to_binary(Used))/binary, " month(s) used)">>,
                        _ = Amt > 0 andalso is_tuple(np_db:cq(C, "SELECT np_credit($1, $2::numeric, $3, $4, $5)", [Owner, Amt, Why, Actor, Id])),
                        {ok, 1} = np_db:cq(C, "DELETE FROM lines WHERE id = $1", [Id]),
                        {ok, Q};
                    E -> E
                end
        end
    end),
    case R of
        {ok, _} -> np_lines:kill_line(Id), R;
        _ -> R
    end.

num(N) -> float_to_binary(float(N), [{decimals, 2}, compact]).
