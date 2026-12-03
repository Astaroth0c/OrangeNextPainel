-module(np_recordings).
-export([done/2, validate/2, programmes/1, drop_files/1]).

%% a deleted movie that came from a recording: its server removes rec_<id>.ts.
%% Only NexPanel's own recording files can go; movie and series files of the library are never deleted.
drop_files(MovieIds) ->
    Rows = np_db:rows("SELECT r.id, coalesce(r.server_id, 1) AS srv FROM recordings r JOIN movies m ON m.id = r.movie_id "
                      "WHERE r.movie_id = ANY($1::bigint[]) AND m.source LIKE '%/rec_' || r.id || '.ts'", [MovieIds]),
    [np_cluster:node_call(S, "/rec_delete", #{<<"id">> => I}, 10000) || #{<<"id">> := I, <<"srv">> := S} <- Rows],
    ok.

%% the engine finished a recording: keep it as a movie (category + bouquets chosen on the recording)
done(B, _Node) ->
    Id = np_util:int(maps:get(<<"id">>, B, 0), 0),
    Bytes = np_util:int(maps:get(<<"bytes">>, B, 0), 0),
    Tz = case np_util:ss(<<"timezone">>) of <<>> -> <<"UTC">>; T -> T end,
    case np_db:row("SELECT r.id, r.title, r.description, r.category_id, r.bouquet_ids, r.server_id, s.name AS stream_name, "
                   "to_char(r.start_at AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS at FROM recordings r JOIN streams s ON s.id = r.stream_id WHERE r.id = $1", [Id, Tz]) of
        undefined -> ok;
        R ->
            case maps:get(<<"ok">>, B, false) of
                true ->
                    Title = case maps:get(<<"title">>, R) of <<>> -> maps:get(<<"stream_name">>, R); X -> X end,
                    {ok, 1, _, [{Mid}]} = np_db:q("INSERT INTO movies(name, category_id, source, container, plot, server_id, enabled) VALUES ($1, $2, $3, 'ts', $4, $5, true) RETURNING id",
                                                  [<<Title/binary, " (", (maps:get(<<"at">>, R))/binary, ")">>, maps:get(<<"category_id">>, R),
                                                   maps:get(<<"path">>, B), maps:get(<<"description">>, R), case maps:get(<<"server_id">>, R) of null -> 1; S -> S end]),
                    np_db:q("UPDATE bouquets SET movie_ids = array_append(movie_ids, $1) WHERE id = ANY($2::bigint[]) AND NOT ($1 = ANY(movie_ids))", [Mid, maps:get(<<"bouquet_ids">>, R)]),
                    np_db:q("UPDATE recordings SET status = 'done', movie_id = $2, bytes = $3, error = '' WHERE id = $1", [Id, Mid, Bytes]),
                    np_cache:bump();
                _ ->
                    np_db:q("UPDATE recordings SET status = 'failed', bytes = $3, error = $2 WHERE id = $1", [Id, maps:get(<<"error">>, B, <<"failed">>), Bytes])
            end
    end.

%% start/end checks; the recording runs on the chosen server, else the channel's timeshift server, else its first server
validate(B, Id) ->
    Cur = case Id of undefined -> #{}; _ -> case np_db:row("SELECT status FROM recordings WHERE id = $1", [Id]) of undefined -> #{}; Row -> Row end end,
    St = maps:get(<<"status">>, Cur, <<"scheduled">>),
    Sid = np_util:int(maps:get(<<"stream_id">>, B, 0), 0),
    Times = case {maps:get(<<"start_at">>, B, undefined), maps:get(<<"end_at">>, B, undefined)} of
                {S, E} when is_binary(S), is_binary(E), S =/= <<>>, E =/= <<>> ->
                    np_db:row("SELECT extract(epoch FROM ($2::text::timestamptz - $1::text::timestamptz))::bigint AS len, ($2::text::timestamptz > now()) AS future", [S, E]);
                _ -> undefined
            end,
    Chan = case Sid of 0 -> undefined; _ -> np_db:row("SELECT archive_server_id, server_ids FROM streams WHERE id = $1", [Sid]) end,
    if
        St =/= <<"scheduled">> -> {error, <<"Only a recording that has not started yet can be changed">>};
        Id =:= undefined, Chan =:= undefined -> {error, <<"Choose a channel">>};
        Id =:= undefined, Times =:= undefined -> {error, <<"Choose the start and the end">>};
        Times =/= undefined -> case Times of
                                   #{<<"len">> := Len} when Len =< 0 -> {error, <<"The end must be after the start">>};
                                   #{<<"len">> := Len} when Len > 12 * 3600 -> {error, <<"A recording can last 12 hours at most">>};
                                   #{<<"future">> := false} -> {error, <<"The end is already past">>};
                                   _ -> {ok, server(B, Chan)}
                               end;
        true -> {ok, B}
    end.

server(B, undefined) -> B;
server(B, Chan) ->
    case maps:get(<<"server_id">>, B, null) of
        null ->
            Srv = case {maps:get(<<"archive_server_id">>, Chan), maps:get(<<"server_ids">>, Chan)} of
                      {A, _} when is_integer(A) -> A;
                      {_, [F | _]} -> F;
                      _ -> 1
                  end,
            B#{<<"server_id">> => Srv};
        _ -> B
    end.

%% upcoming programmes of a channel (to schedule recordings from the guide)
programmes(StreamId) ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(json_build_object('start', p.start_at, 'end', p.stop_at, 'title', p.title, 'description', p.descr) ORDER BY p.start_at), '[]') "
                         "FROM (SELECT DISTINCT ON (p.start_at) p.* FROM epg_programmes p JOIN streams s ON s.epg_channel_id = p.channel_id"
                         " AND (s.epg_source_id IS NULL OR p.source_id = s.epg_source_id) AND (s.epg_lang = '' OR p.lang IN (s.epg_lang, '') OR NOT EXISTS (SELECT 1 FROM epg_programmes lq WHERE lq.channel_id = p.channel_id AND lq.start_at = p.start_at AND lq.lang = s.epg_lang)) WHERE s.id = $1 AND s.epg_channel_id <> '' AND p.stop_at > now() AND p.start_at < now() + interval '8 days' ORDER BY p.start_at LIMIT 400) p",
                         [StreamId]),
    J.
