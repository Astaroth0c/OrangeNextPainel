-module(np_mass).
-export([apply/4, page/1]).

%% Mass edit (XUI style, only the ticked fields change): one UPDATE for every selected row, or for every row matching
%% the list filters, then one reload message per server for the channels that changed.

page(<<"episodes">>) -> <<"series">>;
page(R) -> R.

fields(<<"streams">>) ->
    [{category_id, "bigint"}, {enabled, "boolean"}, {always_on, "boolean"}, {proxy_id, "bigint"}, {user_agent, "text"}, {headers, "text"},
     {tv_archive, "boolean"}, {tv_archive_days, "int"}, {archive_server_id, "bigint"}, {tree_fallback, "boolean"}, {epg_source_id, "bigint"},
     {epg_lang, "text"}, {notes, "text"}];
fields(<<"movies">>) ->
    [{category_id, "bigint"}, {enabled, "boolean"}, {proxy_id, "bigint"}, {user_agent, "text"}, {headers, "text"}, {container, "text"},
     {server_id, "bigint"}, {year, "int"}, {genre, "text"}];
fields(<<"series">>) -> [{category_id, "bigint"}, {enabled, "boolean"}, {year, "int"}, {genre, "text"}];
fields(<<"episodes">>) -> [{enabled, "boolean"}, {container, "text"}, {proxy_id, "bigint"}, {server_id, "bigint"}];
fields(<<"lines">>) ->
    [{enabled, "boolean"}, {is_trial, "boolean"}, {max_connections, "int"}, {owner_id, "bigint"}, {package_id, "bigint"},
     {expires_at, "timestamptz"}, {allowed_formats, "text[]"}, {lock_ip, "text"}, {lock_ua, "text"}, {notes, "text"}];
fields(_) -> [].

bouquet_col(<<"streams">>) -> "live_ids";
bouquet_col(<<"movies">>) -> "movie_ids";
bouquet_col(<<"series">>) -> "series_ids";
bouquet_col(_) -> none.

ints(L) when is_list(L) -> [I || I <- [np_util:int(X, 0) || X <- L], I > 0];
ints(_) -> [].

%% only ids that exist (bouquets, servers that carry channels), in the order given
op(B, K) ->
    case maps:get(K, B, null) of
        #{<<"mode">> := M} = O when M =:= <<"add">>; M =:= <<"remove">>; M =:= <<"replace">> ->
            Ids = ints(maps:get(<<"ids">>, O, [])),
            Sql = case K of <<"servers">> -> "SELECT id FROM servers WHERE id = ANY($1::bigint[]) AND role <> 'proxy'";
                            _ -> "SELECT id FROM bouquets WHERE id = ANY($1::bigint[])" end,
            Ok = [I || #{<<"id">> := I} <- np_db:rows(Sql, [Ids])],
            {M, [I || I <- Ids, lists:member(I, Ok)]};
        _ -> none
    end.

apply(Res, B, U, Ip) ->
    case fields(Res) of
        [] -> {error, <<"Mass edit is not available here">>};
        Fs ->
            Set = case maps:get(<<"set">>, B, #{}) of M when is_map(M) -> M; _ -> #{} end,
            Cols = [{C, Cast, maps:get(atom_to_binary(C), Set)} || {C, Cast} <- Fs, maps:is_key(atom_to_binary(C), Set)],
            Bq = op(B, <<"bouquets">>),
            Srv = case Res of <<"streams">> -> op(B, <<"servers">>); _ -> none end,
            Ext = case Res of <<"lines">> -> np_util:int(maps:get(<<"extend_days">>, B, 0), 0); _ -> 0 end,
            case Cols =:= [] andalso Bq =:= none andalso Srv =:= none andalso Ext =< 0 of
                true -> {error, <<"Tick at least one field to change">>};
                false ->
                    case target(Res, B) of
                        {error, _} = E -> E;
                        {W, P} -> run(Res, W, P, Cols, Bq, Srv, Ext, {U, Ip})
                    end
            end
    end.

%% selected ids, or every row of the list filters ("select all N results")
target(Res, B) ->
    case {ints(maps:get(<<"ids">>, B, [])), maps:get(<<"all">>, B, false)} of
        {[_ | _] = Ids, _} -> {"t.id = ANY($1::bigint[])", [Ids]};
        {[], true} ->
            Qs = maps:from_list([{K, np_util:bin(V)} || {K, V} <- maps:to_list(case maps:get(<<"filter">>, B, #{}) of F when is_map(F) -> F; _ -> #{} end),
                                                        V =/= null, V =/= <<>>]),
            np_crud:where_qs(np_crud:spec(Res), Qs, np_admin:live_scope_qs(Res, Qs));
        _ -> {error, <<"Select at least one row">>}
    end.

run(Res, W, P, Cols, Bq, Srv, Ext, {U, Ip}) ->
    T = maps:get(t, np_crud:spec(Res)),
    {Sets, Params} = sets(Res, Cols, Bq, Srv, Ext, length(P)),
    Sql = case Sets of
              [] -> ["SELECT t.id FROM ", T, " t WHERE ", W];
              _ -> ["UPDATE ", T, " t SET ", lists:join(", ", Sets), " FROM jsonb_populate_record(NULL::", T, ", $", integer_to_list(length(P) + 1),
                    "::jsonb) r WHERE ", W, " RETURNING t.id"]
          end,
    case np_db:q(iolist_to_binary(Sql), case Sets of [] -> P; _ -> P ++ Params end) of
        {error, _} = E -> E;
        R ->
            Ids = [I || {I} <- rows(R)],
            BqN = case {bouquet_col(Res), Bq} of {none, _} -> 0; {_, none} -> 0; {Col, {M, Bs}} -> bouquets(Col, M, Ids, Bs) end,
            after_edit(Res, Ids, Cols),
            np_log:act(U, Ip, <<"mass_edit">>, Res, null,
                       #{<<"count">> => length(Ids), <<"fields">> => [atom_to_binary(C) || {C, _, _} <- Cols],
                         <<"bouquets">> => opj(Bq), <<"servers">> => opj(Srv), <<"extend_days">> => Ext}),
            {ok, #{<<"updated">> => length(Ids), <<"bouquets_changed">> => BqN}}
    end.

rows({ok, _, Rows}) -> Rows;
rows({ok, _, _, Rows}) -> Rows;
rows(_) -> [].

opj(none) -> null;
opj({M, Ids}) -> #{<<"mode">> => M, <<"ids">> => Ids}.

ph(N) -> "$" ++ integer_to_list(N).

%% the ticked values go through jsonb_populate_record (same typing as a normal save); $N0+1 = that record
sets(Res, Cols, Bq, Srv, Ext, N0) ->
    Rec = maps:from_list([{atom_to_binary(C), V} || {C, _, V} <- Cols]),
    %% expiry date and extend ticked together: the extend applies on top of the new date
    S1 = [[atom_to_list(C), " = r.", atom_to_list(C)] || {C, _, _} <- Cols, not (C =:= expires_at andalso Ext > 0)],
    {S2, P2, N2} = case {Res, Bq} of
                       {<<"lines">>, {M, Bs}} -> {S1 ++ [array_set("bouquet_ids", M, ph(N0 + 2))], [Bs], N0 + 2};
                       _ -> {S1, [], N0 + 1}
                   end,
    {S3, P3} = case Srv of
                   none -> {S2, P2};
                   {M2, Ss} -> {S2 ++ [array_set("server_ids", M2, ph(N2 + 1)), tree_set(M2, ph(N2 + 1))], P2 ++ [Ss]}
               end,
    S4 = case Ext > 0 of
             true -> S3 ++ ["expires_at = greatest(now(), coalesce(r.expires_at, t.expires_at, now())) + make_interval(days => " ++ integer_to_list(Ext) ++ ")"];
             false -> S3
         end,
    {S4, [np_util:enc(Rec) | P3]}.

%% order kept: added ids go at the end, removed ids leave the others in place
array_set(Col, <<"add">>, Ph) ->
    [Col, " = t.", Col, " || ARRAY(SELECT x FROM unnest(", Ph, "::bigint[]) WITH ORDINALITY u(x, i) WHERE NOT x = ANY(t.", Col, ") ORDER BY i)"];
array_set(Col, <<"remove">>, Ph) ->
    [Col, " = ARRAY(SELECT x FROM unnest(t.", Col, ") WITH ORDINALITY u(x, i) WHERE NOT x = ANY(", Ph, "::bigint[]) ORDER BY i)"];
array_set(Col, <<"replace">>, Ph) -> [Col, " = ", Ph, "::bigint[]"].

%% relay tree (server -> parent): a removed server leaves it, with the servers that took the channel from it
tree_set(<<"add">>, _) -> "server_tree = t.server_tree";
tree_set(<<"replace">>, _) -> "server_tree = '{}'::jsonb";
tree_set(<<"remove">>, Ph) ->
    ["server_tree = coalesce((SELECT jsonb_object_agg(k, v) FROM jsonb_each(t.server_tree) e(k, v) WHERE NOT k::bigint = ANY(", Ph,
     "::bigint[]) AND NOT coalesce(nullif(v #>> '{}', ''), '0')::bigint = ANY(", Ph, "::bigint[])), '{}'::jsonb)"].

bouquets(_, _, [], _) -> 0;
bouquets(Col, <<"replace">>, Ids, Bs) ->
    {ok, A} = np_db:q(iolist_to_binary(["UPDATE bouquets SET ", Col, " = ARRAY(SELECT x FROM unnest(", Col, ") WITH ORDINALITY u(x, i) WHERE NOT x = ANY($1::bigint[]) ORDER BY i) "
                                        "WHERE NOT id = ANY($2::bigint[]) AND ", Col, " && $1::bigint[]"]), [Ids, Bs]),
    A + bouquets(Col, <<"add">>, Ids, Bs);
bouquets(_, _, _, []) -> 0;
bouquets(Col, M, Ids, Bs) ->
    Set = case M of
              <<"remove">> -> [Col, " = ARRAY(SELECT x FROM unnest(", Col, ") WITH ORDINALITY u(x, i) WHERE NOT x = ANY($1::bigint[]) ORDER BY i)"];
              _ -> [Col, " = ", Col, " || ARRAY(SELECT x FROM unnest($1::bigint[]) WITH ORDINALITY u(x, i) WHERE NOT x = ANY(", Col, ") ORDER BY i)"]
          end,
    {ok, N} = np_db:q(iolist_to_binary(["UPDATE bouquets SET ", Set, " WHERE id = ANY($2::bigint[])"]), [Ids, Bs]),
    N.

after_edit(_, [], _) -> ok;
after_edit(Res, Ids, Cols) ->
    _ = lists:member(Res, [<<"streams">>, <<"movies">>, <<"series">>, <<"episodes">>]) andalso np_cache:bump() =:= ok,
    case Res of
        <<"streams">> -> spawn(fun() -> np_admin:ctrl_ids(<<"reload">>, Ids) end);
        <<"lines">> ->
            case lists:keyfind(enabled, 1, Cols) of
                {enabled, _, false} -> spawn(fun() -> [catch np_lines:kill_line(I) || I <- Ids] end);
                _ -> ok
            end;
        _ -> ok
    end,
    ok.
