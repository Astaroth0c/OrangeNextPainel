-module(np_cards).
%% Announcement cards (admin > Announcement cards): the admin's text, drawn into a picture by the engines (Go,
%% cardtext.go), shown for a few seconds to the chosen viewers of live channels (TS) in place of the channel's picture,
%% then the channel at its live edge (card.go); MAG boxes watching a film or an episode get the text as a message
%% (other apps on a film / an episode cannot be paused by the server: not counted). Viewers are chosen by line,
%% reseller (with its sub-resellers), kind (live / MAG on films and series), channel and category.
-export([list/0, image/1, render/1, preview/1, send/3, status/1, options/0, save_options/3]).

%% the last 5 cards sent (older ones and their pictures are not kept)
list() ->
    np_db:rows("SELECT id, title, body, secs, target::text AS target, result::text AS result, created_by, created_at::text AS created_at "
               "FROM announcement_cards ORDER BY id DESC LIMIT 5", []).

image(Id) ->
    case np_db:val("SELECT image FROM announcement_cards WHERE id = $1", [Id]) of
        B when is_binary(B) -> {ok, B};
        _ -> {error, not_found}
    end.

%% kept for every card: the apps (user agent, a part of it, any case) that never get one, and whether restreamer lines are
%% left out (their viewers are someone else's customers: on by default)
options() ->
    #{<<"exclude_ua">> => case np_db:setting(<<"cards_exclude_ua">>) of L when is_list(L) -> L; _ -> [] end,
      <<"skip_restreamers">> => np_db:setting(<<"cards_skip_restreamers">>) =/= false}.

save_options(B, U, Ip) ->
    Ua = lists:usort([V || X <- case maps:get(<<"exclude_ua">>, B, []) of L when is_list(L) -> L; _ -> [] end,
                           is_binary(X), V <- [string:trim(X)], V =/= <<>>]),
    Skip = maps:get(<<"skip_restreamers">>, B, true) =/= false,
    case Ua of
        _ when length(Ua) > 100 -> {error, <<"100 apps at most">>};
        _ ->
            case [X || X <- Ua, byte_size(X) > 120] of
                [_ | _] -> {error, <<"An app name is too long (120 characters at most)">>};
                [] ->
                    [np_db:q("INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [K, np_util:enc(V)])
                     || {K, V} <- [{<<"cards_exclude_ua">>, Ua}, {<<"cards_skip_restreamers">>, Skip}]],
                    np_cache:ldel(settings),
                    np_log:act(U, Ip, <<"announcement_card_options">>, <<"settings">>, null, #{<<"exclude_ua">> => Ua, <<"skip_restreamers">> => Skip}),
                    {ok, options()}
            end
    end.

%% the card's picture for the page (drawn by a load balancer, never by the main of a cluster: np_cluster:card_call)
render(B) ->
    case np_cluster:card_call("/card_render", text(B), 15000) of
        {200, P = <<137, "PNG", _/binary>>} -> {ok, P};
        {error, no_lb} -> {error, <<"No load balancer is online to draw the card">>};
        {error, {lbs, F}} -> {error, np_cluster:card_error(F)};
        _ -> {error, <<"The streaming engine could not draw the card">>}
    end.

text(B) ->
    Brand = case np_db:setting(<<"service_name">>) of S when is_binary(S) -> S; _ -> <<>> end,
    #{<<"title">> => trim(maps:get(<<"title">>, B, <<>>)), <<"body">> => trim(maps:get(<<"body">>, B, <<>>)),
      <<"style">> => style(maps:get(<<"style">>, B, <<>>)), <<"brand">> => Brand}.

style(S) when S =:= <<"night">>; S =:= <<"alert">>; S =:= <<"light">> -> S;
style(_) -> <<"night">>.

%% who would get the card now (nothing sent)
preview(B) ->
    case target(B) of
        {ok, T} -> {ok, summary(classify(T), #{})};
        E -> E
    end.

send(B, U, Ip) ->
    Tx = #{<<"title">> := Title, <<"body">> := Body} = text(B),
    Secs = np_util:int(maps:get(<<"secs">>, B, 15), 15),
    case target(B) of
        _ when Title =:= <<>>, Body =:= <<>> -> {error, <<"Write the card's text">>};
        _ when byte_size(Title) > 200; byte_size(Body) > 1000 -> {error, <<"The text is too long">>};
        _ when Secs < 5; Secs > 60 -> {error, <<"The card shows between 5 and 60 seconds">>};
        {error, _} = E -> E;
        {ok, T} ->
            case render(Tx) of
                {error, _} = E -> E;
                {ok, Png} ->
                    Uid = case U of #{<<"id">> := I} -> I; _ -> null end,
                    Id = np_db:val("INSERT INTO announcement_cards(title, body, secs, image, target, created_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING id",
                                   [Title, Body, Secs, Png, np_util:enc(maps:with([<<"who">>, <<"line_ids">>, <<"reseller_ids">>, <<"live">>, <<"movie">>,
                                                                                    <<"series">>, <<"channel_ids">>, <<"category_ids">>, <<"style">>], B)), Uid]),
                    C = classify(T),
                    Msg = case {Title, Body} of {<<>>, _} -> Body; {_, <<>>} -> Title; _ -> <<Title/binary, "\n", Body/binary>> end,
                    Rs = maps:get(who, T) =:= <<"lines">> orelse not maps:get(<<"skip_restreamers">>, options()),
                    Sent = maps:fold(fun(Node, Cids, Acc) ->
                                         Acc#{Node => engine(Node, Tx#{<<"id">> => Id, <<"secs">> => Secs, <<"conns">> => Cids, <<"restreamers">> => Rs})}
                                     end, #{}, maps:get(engine, C)),
                    [np_kv:q(["SET", <<"np:magmsg:", (integer_to_binary(D))/binary>>, Msg, "EX", 3600]) || D <- maps:get(mag, C)],
                    R = summary(C, Sent),
                    np_db:q("UPDATE announcement_cards SET result = $2::jsonb WHERE id = $1", [Id, np_util:enc(R)]),
                    np_db:q("DELETE FROM announcement_cards WHERE id < (SELECT min(id) FROM (SELECT id FROM announcement_cards ORDER BY id DESC LIMIT 5) k)", []),
                    np_log:act(U, Ip, <<"announcement_card">>, <<"announcement_cards">>, Id,
                               #{<<"title">> => Title, <<"live">> => maps:get(<<"live">>, R), <<"mag">> => maps:get(<<"mag">>, R)}),
                    {ok, R#{<<"id">> => Id}}
            end
    end.

%% what became of a card: the engines' counts (shown, back to the channel, not possible and why)
status(Id) ->
    case np_db:row("SELECT result::text AS result FROM announcement_cards WHERE id = $1", [Id]) of
        undefined -> {error, not_found};
        #{<<"result">> := RJ} ->
            R = json:decode(RJ),
            Nodes = maps:keys(maps:get(<<"nodes">>, R, #{})),
            Eng = lists:foldl(fun(N, Acc) ->
                                  case np_cluster:node_call(np_util:int(N), "/card_status", #{<<"id">> => Id}, 8000) of
                                      {200, J} -> maps:fold(fun(K, V, A) -> A#{K => maps:get(K, A, 0) + V} end, Acc, json:decode(J));
                                      _ -> Acc#{<<"unreachable">> => maps:get(<<"unreachable">>, Acc, 0) + 1}
                                  end
                              end, #{}, Nodes),
            {ok, R#{<<"engine">> => Eng}}
    end.

%% ---------- choosing the viewers ----------

target(B) ->
    Who = maps:get(<<"who">>, B, <<"all">>),
    Lines = ids(maps:get(<<"line_ids">>, B, [])),
    Res = ids(maps:get(<<"reseller_ids">>, B, [])),
    Kinds = [K || K <- [<<"live">>, <<"movie">>, <<"series">>], maps:get(K, B, false) =:= true],
    Chans = ids(maps:get(<<"channel_ids">>, B, [])),
    Cats = ids(maps:get(<<"category_ids">>, B, [])),
    if
        Kinds =:= [] -> {error, <<"Choose live channels or MAG boxes on films / series">>};
        Who =:= <<"lines">>, Lines =:= [] -> {error, <<"Choose the lines">>};
        Who =:= <<"resellers">>, Res =:= [] -> {error, <<"Choose the resellers">>};
        Who =/= <<"all">>, Who =/= <<"lines">>, Who =/= <<"resellers">> -> {error, <<"Choose who gets the card">>};
        true ->
            Owners = case Who of
                         <<"resellers">> ->
                             [I || #{<<"id">> := I} <- np_db:rows(
                                 "WITH RECURSIVE t AS (SELECT id FROM users WHERE id = ANY($1::bigint[]) AND role = 'reseller' "
                                 "UNION SELECT u.id FROM users u JOIN t ON u.parent_id = t.id WHERE u.role = 'reseller') SELECT id FROM t", [Res])];
                         _ -> []
                     end,
            CatKind = maps:from_list([{I, K} || #{<<"id">> := I, <<"kind">> := K} <- np_db:rows("SELECT id, kind FROM categories WHERE id = ANY($1::bigint[])", [Cats])]),
            {ok, #{who => Who, lines => Lines, owners => Owners, kinds => Kinds, chans => Chans,
                   cats => #{K => [I || I <- Cats, maps:get(I, CatKind, none) =:= K] || K <- [<<"live">>, <<"movie">>, <<"series">>]}}}
    end.

ids(L) when is_list(L) -> lists:usort([I || V <- L, I <- [np_util:int(V, -1)], I > 0]);
ids(_) -> [].

%% the current viewers the card is for, by what can be done: engine (live TS, by server), mag (box ids), skipped (why)
classify(T = #{kinds := Kinds}) ->
    Conns0 = [C || C = #{<<"type">> := Ty} <- np_live:all(), lists:member(kind(Ty), Kinds), who(T, C)],
    %% films / series: only the lines with a MAG box (the message); other apps are not counted
    Mags = maps:from_list([{L, D} || #{<<"line_id">> := L, <<"id">> := D} <- np_db:rows(
        "SELECT line_id, id FROM devices WHERE kind = 'mag' AND line_id = ANY($1::bigint[])",
        [lists:usort([np_util:int(L) || #{<<"line_id">> := L, <<"type">> := Ty} <- Conns0, kind(Ty) =/= <<"live">>])])]),
    Conns = [C || C = #{<<"type">> := Ty, <<"line_id">> := L} <- Conns0, kind(Ty) =:= <<"live">> orelse maps:is_key(np_util:int(L), Mags)],
    Cats = content_cats(Conns),
    Opt = options(),
    Lids = lists:usort([np_util:int(L) || #{<<"line_id">> := L} <- Conns]),
    RsLines = [L || #{<<"id">> := L} <- np_db:rows("SELECT id FROM lines WHERE is_restreamer AND id = ANY($1::bigint[])", [Lids])],
    %% lines chosen by name: every connection of the line gets it, the exclusions are for everyone / resellers' clients
    {Ua, Rs} = case T of
                   #{who := <<"lines">>} -> {[], []};
                   _ -> {[string:lowercase(X) || X <- maps:get(<<"exclude_ua">>, Opt)],
                         case maps:get(<<"skip_restreamers">>, Opt) of true -> RsLines; false -> [] end}
               end,
    {Out, Mine} = lists:partition(fun(C) -> excluded(C, Ua, Rs) =/= false end, [C || C <- Conns, where(T, C, Cats)]),
    Acc0 = lists:foldl(fun(C, A) -> skip(excluded(C, Ua, Rs), A) end, #{engine => #{}, mag => [], skipped => #{}, n => length(Mine) + length(Out),
                                                                       rs => length([L || L <- RsLines, not lists:member(L, Rs)])}, Out),
    lists:foldl(fun(C, Acc) -> place(C, Mags, Acc) end, Acc0, Mine).

%% left out by the options: a restreamer line, an app of the list
excluded(#{<<"line_id">> := L} = C, Ua, Rs) ->
    case lists:member(np_util:int(L), Rs) of
        true -> <<"restreamer">>;
        false ->
            A = string:lowercase(case maps:get(<<"ua">>, C, <<>>) of V when is_binary(V) -> V; _ -> <<>> end),
            case lists:any(fun(X) -> binary:match(A, X) =/= nomatch end, Ua) of true -> <<"excluded_app">>; false -> false end
    end.

kind(<<"timeshift">>) -> <<"live">>;
kind(K) -> K.

who(#{who := <<"all">>}, _) -> true;
who(#{who := <<"lines">>, lines := L}, #{<<"line_id">> := Lid}) -> lists:member(np_util:int(Lid), L);
who(#{who := <<"resellers">>, owners := O}, #{<<"owner_id">> := Oid}) -> lists:member(np_util:int(Oid, -1), O).

%% live: the chosen channels or live categories (none chosen: every channel); films / series: their chosen categories
where(#{chans := Ch, cats := Cs}, C = #{<<"type">> := Ty}, Cats) ->
    K = kind(Ty),
    Want = maps:get(K, Cs),
    Id = np_util:int(maps:get(<<"content_id">>, C, 0)),
    Of = maps:get({K, Id}, Cats, []),
    case {K, Ch, Want} of
        {<<"live">>, [], []} -> true;
        {<<"live">>, _, _} -> lists:member(Id, Ch) orelse lists:any(fun(X) -> lists:member(X, Want) end, Of);
        {_, _, []} -> true;
        _ -> lists:any(fun(X) -> lists:member(X, Want) end, Of)
    end.

content_cats(Conns) ->
    By = fun(K) -> lists:usort([np_util:int(I) || #{<<"type">> := Ty, <<"content_id">> := I} <- Conns, kind(Ty) =:= K]) end,
    Q = fun(K, Sql) ->
            [{{K, I}, [Ca | Cs]} || #{<<"id">> := I, <<"category_id">> := Ca, <<"category_ids">> := Cs} <- np_db:rows(Sql, [By(K)])]
        end,
    maps:from_list(Q(<<"live">>, "SELECT id, category_id, category_ids FROM streams WHERE id = ANY($1::bigint[])")
                   ++ Q(<<"movie">>, "SELECT id, category_id, category_ids FROM movies WHERE id = ANY($1::bigint[])")
                   ++ Q(<<"series">>, "SELECT e.id, s.category_id, s.category_ids FROM episodes e JOIN series s ON s.id = e.series_id WHERE e.id = ANY($1::bigint[])")).

place(#{<<"type">> := <<"live">>, <<"fmt">> := F, <<"node">> := N, <<"conn_id">> := Cid}, _, Acc = #{engine := E}) when F =:= <<"ts">>; F =:= <<"m3u8">> ->
    Acc#{engine := E#{N => [Cid | maps:get(N, E, [])]}};
place(#{<<"type">> := <<"live">>}, _, Acc) -> skip(<<"other_format">>, Acc);
place(#{<<"type">> := <<"timeshift">>}, _, Acc) -> skip(<<"timeshift">>, Acc);
place(#{<<"line_id">> := L}, Mags, Acc = #{mag := M}) ->
    D = maps:get(np_util:int(L), Mags),
    case lists:member(D, M) of true -> Acc; false -> Acc#{mag := [D | M]} end.

skip(Why, Acc = #{skipped := S}) -> Acc#{skipped := S#{Why => maps:get(Why, S, 0) + 1}}.

engine(Node, Job = #{<<"conns">> := Cids}) ->
    case np_cluster:node_call(np_util:int(Node), "/card", Job, 20000) of
        {200, J} -> json:decode(J);
        _ -> #{<<"unreachable">> => length(Cids)}
    end.

summary(#{engine := E, mag := M, skipped := S, n := N, rs := Rs}, Sent) ->
    #{<<"viewers">> => N, <<"live">> => lists:sum([length(L) || L <- maps:values(E)]), <<"mag">> => length(M), <<"skipped">> => S,
      <<"restreamer_lines">> => Rs, <<"nodes">> => Sent}.

trim(B) when is_binary(B) -> string:trim(B);
trim(_) -> <<>>.
