-module(np_tickets).
-export([list/3, get/2, create/3, reply/4, close/2, unread/1, inbox/1]).

%% Support tickets from resellers to the administrators (like XUI). Who = admin | reseller id.

who_sql(admin) -> {"TRUE", []};
who_sql(Rid) -> {"t.reseller_id = $1", [Rid]}.

list(Who, Status, Q) ->
    {W, P} = who_sql(Who),
    N = length(P) + 1,
    S = case Status of <<"open">> -> " AND t.status <> 'closed'"; <<"closed">> -> " AND t.status = 'closed'"; _ -> "" end,
    {ok, J} = np_db:json(["SELECT coalesce(json_agg(x ORDER BY x.updated_at DESC), '[]') FROM (SELECT t.id, t.subject, t.status, t.created_at, t.updated_at, "
                          "t.reseller_id, u.username AS reseller, ", unread_col(Who), " AS unread, "
                          "(SELECT left(m.body, 140) FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_message, "
                          "(SELECT count(*) FROM ticket_messages m WHERE m.ticket_id = t.id) AS messages "
                          "FROM tickets t LEFT JOIN users u ON u.id = t.reseller_id WHERE ", W, S, " AND ($", integer_to_list(N), " = '' OR t.subject ILIKE '%' || $",
                          integer_to_list(N), " || '%' OR u.username ILIKE '%' || $", integer_to_list(N), " || '%') LIMIT 500) x"], P ++ [Q]),
    J.

unread_col(admin) -> "t.admin_unread";
unread_col(_) -> "t.reseller_unread".

unread(admin) -> np_db:val("SELECT count(*) FROM tickets WHERE admin_unread AND status <> 'closed'", []);
unread(Rid) -> np_db:val("SELECT count(*) FROM tickets WHERE reseller_unread AND reseller_id = $1", [Rid]).

%% top bar bell: unread count + the 5 latest unread tickets
inbox(Who) ->
    {W, P} = who_sql(Who),
    Open = case Who of admin -> " AND t.status <> 'closed'"; _ -> "" end,
    {ok, J} = np_db:json(["SELECT json_build_object('count', count(*), 'latest', coalesce(json_agg(x ORDER BY x.updated_at DESC) FILTER (WHERE x.rn <= 5), '[]')) FROM ("
                          "SELECT t.id, t.subject, t.status, t.updated_at, u.username AS reseller, row_number() OVER (ORDER BY t.updated_at DESC) AS rn, "
                          "(SELECT left(m.body, 160) FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_message, "
                          "(SELECT m.author_name FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS author "
                          "FROM tickets t LEFT JOIN users u ON u.id = t.reseller_id WHERE ", W, " AND ", unread_col(Who), Open, ") x"], P),
    J.

owns(admin, _) -> true;
owns(Rid, Id) -> np_db:val("SELECT count(*) FROM tickets WHERE id = $1 AND reseller_id = $2", [Id, Rid]) =:= 1.

get(Who, Id) ->
    case owns(Who, Id) of
        false -> undefined;
        true ->
            np_db:q(case Who of admin -> "UPDATE tickets SET admin_unread = false WHERE id = $1"; _ -> "UPDATE tickets SET reseller_unread = false WHERE id = $1" end, [Id]),
            {ok, J} = np_db:json("SELECT json_build_object('ticket', (SELECT row_to_json(x) FROM (SELECT t.*, u.username AS reseller FROM tickets t "
                                 "LEFT JOIN users u ON u.id = t.reseller_id WHERE t.id = $1) x), 'messages', coalesce((SELECT json_agg(m ORDER BY m.id) "
                                 "FROM ticket_messages m WHERE m.ticket_id = $1), '[]'))", [Id]),
            J
    end.

text(B, K, Max) ->
    case string:trim(maps:get(K, B, <<>>)) of
        V when is_binary(V), V =/= <<>>, byte_size(V) =< Max -> {ok, V};
        V when is_binary(V), V =/= <<>> -> {error, <<"The text is too long">>};
        _ -> {error, <<"Please write a subject and a message">>}
    end.

create(U, Subject0, Body0) ->
    case {text(#{s => Subject0}, s, 150), text(#{b => Body0}, b, 5000)} of
        {{ok, S}, {ok, B}} ->
            np_db:tx(fun(C) ->
                {ok, 1, _, [{Id}]} = np_db:cq(C, "INSERT INTO tickets(reseller_id, subject) VALUES ($1, $2) RETURNING id", [maps:get(<<"id">>, U), S]),
                {ok, 1} = np_db:cq(C, "INSERT INTO ticket_messages(ticket_id, author_id, author_name, from_admin, body) VALUES ($1, $2, $3, false, $4)",
                                   [Id, maps:get(<<"id">>, U), maps:get(<<"username">>, U), B]),
                {ok, Id}
            end);
        {{error, E}, _} -> {error, E};
        {_, {error, E}} -> {error, E}
    end.

reply(Who, Id, U, Body0) ->
    case {owns(Who, Id), text(#{b => Body0}, b, 5000)} of
        {false, _} -> {error, <<"Ticket not found">>};
        {_, {error, E}} -> {error, E};
        {true, {ok, B}} ->
            Admin = Who =:= admin,
            {ok, 1} = np_db:q("INSERT INTO ticket_messages(ticket_id, author_id, author_name, from_admin, body) VALUES ($1, $2, $3, $4, $5)",
                              [Id, maps:get(<<"id">>, U), maps:get(<<"username">>, U), Admin, B]),
            np_db:q(case Admin of
                        true -> "UPDATE tickets SET status = 'answered', reseller_unread = true, admin_unread = false, updated_at = now() WHERE id = $1";
                        false -> "UPDATE tickets SET status = 'open', admin_unread = true, reseller_unread = false, updated_at = now() WHERE id = $1"
                    end, [Id]),
            ok
    end.

close(Who, Id) ->
    case owns(Who, Id) of
        false -> {error, <<"Ticket not found">>};
        true -> np_db:q("UPDATE tickets SET status = 'closed', admin_unread = false, updated_at = now() WHERE id = $1", [Id]), ok
    end.
