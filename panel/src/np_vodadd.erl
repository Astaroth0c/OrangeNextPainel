-module(np_vodadd).
-export([m3u_preview/1, m3u_import/3, list_preview/2, list_import/4, files/1, season_bulk/3, bouquets/2, set_bouquets/3, parse/1, container/2, containers/3, detect/1,
         browse/1, exists/1, folder_import/2, folder_preview/1, folder_items/1]).

%% XC VM style ways to add movies and series: an M3U list (URL or pasted), a whole season at once, bouquets from the form

-define(VIDEO, [<<"mp4">>, <<"mkv">>, <<"avi">>, <<"m4v">>, <<"mov">>, <<"webm">>, <<"mpg">>, <<"mpeg">>, <<"wmv">>, <<"flv">>, <<"m2ts">>, <<"ts">>]).
-define(BATCH, 1000).

err(M) -> throw({vod, M}).

ints(L) when is_list(L) -> [I || I <- [np_util:int(X, 0) || X <- L], I > 0];
ints(_) -> [].

%% ---- M3U ---------------------------------------------------------------------------------------------------------

m3u_preview(B) ->
    Text = case {maps:get(<<"url">>, B, <<>>), maps:get(<<"text">>, B, <<>>)} of
               {U, _} when is_binary(U), U =/= <<>> -> fetch(string:trim(U));
               {_, T} when is_binary(T), T =/= <<>> -> T;
               _ -> err(<<"Paste the M3U list or give its URL">>)
           end,
    {Items, Live} = parse(Text),
    Items =:= [] andalso err(case Live of 0 -> <<"No movie or episode found in this list">>;
                                         _ -> <<"This list only has live channels (", (integer_to_binary(Live))/binary, ")">> end),
    Srcs = [maps:get(<<"source">>, I) || I <- Items],
    Have = sets:from_list([S || #{<<"source">> := S} <- np_db:rows("SELECT source FROM movies WHERE source = ANY($1::text[]) "
                                                                   "UNION SELECT source FROM episodes WHERE source = ANY($1::text[])", [Srcs])]),
    Out = [I#{<<"exists">> => sets:is_element(maps:get(<<"source">>, I), Have)} || I <- Items],
    Eps = [I || I = #{<<"kind">> := <<"episode">>} <- Out],
    #{<<"items">> => Out, <<"movies">> => length(Out) - length(Eps), <<"episodes">> => length(Eps),
      <<"series">> => length(lists:usort([string:lowercase(maps:get(<<"series">>, E)) || E <- Eps])),
      <<"existing">> => length([x || #{<<"exists">> := true} <- Out]), <<"skipped_live">> => Live}.

fetch(U) ->
    case uri_string:parse(U) of
        #{scheme := S, host := H} when (S =:= <<"http">> orelse S =:= <<"https">>), H =/= <<>> -> ok;
        _ -> err(<<"The URL must start with http:// or https://">>)
    end,
    case httpc:request(get, {binary_to_list(U), [{"user-agent", "NexPanel"}]}, [{timeout, 90000}, {connect_timeout, 10000}, {autoredirect, true}],
                       [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, Body}} -> Body;
        {ok, {{_, C, _}, _, _}} -> err(<<"The list answered HTTP ", (integer_to_binary(C))/binary>>);
        _ -> err(<<"The list could not be downloaded">>)
    end.

%% {Items, live channels skipped}; parse(Text, true): the live channels are items too (Content > Import list)
parse(Text) -> parse(Text, false).
parse(Text, Keep) ->
    Lines = [string:trim(L) || L <- binary:split(Text, [<<"\r\n">>, <<"\n">>, <<"\r">>], [global])],
    put(np_m3u_live, Keep),
    {Items, Live} = parse(Lines, undefined, [], 0),
    {[I#{<<"n">> => N} || {N, I} <- lists:zip(lists:seq(1, length(Items)), Items)], Live}.

parse([], _, Acc, Live) -> {lists:reverse(Acc), Live};
parse([<<"#EXTINF", _/binary>> = L | T], _, Acc, Live) -> parse(T, L, Acc, Live);
parse([<<"#", _/binary>> | T], Inf, Acc, Live) -> parse(T, Inf, Acc, Live);
parse([<<>> | T], Inf, Acc, Live) -> parse(T, Inf, Acc, Live);
parse([Url | T], Inf, Acc, Live) ->
    case item(Inf, Url) of
        {live, I} ->
            case get(np_m3u_live) of
                true -> parse(T, undefined, [I | Acc], Live);
                _ -> parse(T, undefined, Acc, Live + 1)
            end;
        skip -> parse(T, undefined, Acc, Live);
        I -> parse(T, undefined, [I | Acc], Live)
    end.

item(Inf, Url) ->
    case Url of
        <<"http://", _/binary>> -> item1(Inf, Url);
        <<"https://", _/binary>> -> item1(Inf, Url);
        <<"/", _/binary>> -> item1(Inf, Url);
        _ -> skip
    end.

item1(Inf, Url) ->
    Path = hd(binary:split(Url, [<<"?">>, <<"#">>])),
    Ext = case filename:extension(Path) of <<".", X/binary>> -> string:lowercase(X); _ -> <<>> end,
    Display = case Inf of undefined -> filename:rootname(filename:basename(Path)); _ -> display(Inf) end,
    Name0 = case attr(Inf, "tvg-name") of <<>> -> Display; N -> N end,
    Ep = re:run(Name0, "^(.*?)[\\s._\\-|]*[Ss](\\d{1,2})[\\s._\\-]*[Ee](\\d{1,3})", [{capture, all_but_first, binary}, unicode]),
    IsMovie = binary:match(Path, <<"/movie/">>) =/= nomatch,
    IsLive = binary:match(Path, <<"/live/">>) =/= nomatch,
    Kind = if
               element(1, Ep) =:= match -> episode;
               IsMovie -> movie;
               IsLive -> live;
               Ext =:= <<"ts">>; Ext =:= <<"m3u8">>; Ext =:= <<>> -> live;
               true -> case lists:member(Ext, ?VIDEO) of true -> movie; false -> live end
           end,
    Base = #{<<"source">> => Url, <<"container">> => case lists:member(Ext, ?VIDEO) of true -> Ext; false -> <<"mp4">> end,
             <<"poster">> => attr(Inf, "tvg-logo"), <<"group">> => attr(Inf, "group-title"), <<"title">> => Display},
    case {Kind, Ep} of
        {live, _} -> {live, #{<<"kind">> => <<"live">>, <<"source">> => Url, <<"name">> => clean(Display), <<"logo">> => attr(Inf, "tvg-logo"),
                              <<"group">> => attr(Inf, "group-title"), <<"epg">> => attr(Inf, "tvg-id")}};
        {episode, {match, [S, Se, E]}} ->
            Base#{<<"kind">> => <<"episode">>, <<"series">> => clean(case clean(S) of <<>> -> Display; S1 -> S1 end),
                  <<"season">> => binary_to_integer(Se), <<"episode">> => binary_to_integer(E), <<"name">> => clean(Name0)};
        _ ->
            {Name, Year} = year(clean(Name0)),
            Base#{<<"kind">> => <<"movie">>, <<"name">> => Name, <<"year">> => Year}
    end.

display(Inf) ->
    %% text after the last comma that is outside quotes
    case re:run(Inf, "^#EXTINF[^,]*?(?:\"[^\"]*\"[^,\"]*?)*,(.*)$", [{capture, all_but_first, binary}, unicode]) of
        {match, [D]} -> string:trim(D);
        _ -> <<>>
    end.

attr(undefined, _) -> <<>>;
attr(Inf, K) ->
    case re:run(Inf, K ++ "=\"([^\"]*)\"", [{capture, all_but_first, binary}, caseless, unicode]) of
        {match, [V]} -> string:trim(V);
        _ -> <<>>
    end.

clean(B) -> string:trim(re:replace(B, "[\\s._\\-|]+$", "", [{return, binary}, unicode])).

%% "Title (2019)" / "Title 2019" -> {Title, 2019}
year(N) ->
    case re:run(N, "^(.+?)[\\s._\\-]*[\\(\\[]?((?:19|20)\\d\\d)[\\)\\]]?$", [{capture, all_but_first, binary}, unicode]) of
        {match, [T, Y]} -> {clean(T), binary_to_integer(Y)};
        _ -> {N, null}
    end.

%% categories: "group" = one per group-title (created when missing), "none", or a category id
cat_map(Mode, Kind, Items) ->
    case Mode of
        <<"group">> ->
            %% one category per group, whatever its case ("News" and "news" are the same group)
            Gs = maps:to_list(lists:foldl(fun(G, M) -> K = string:lowercase(G), maps:put(K, maps:get(K, M, G), M) end, #{},
                                          [G || #{<<"group">> := G} <- Items, G =/= <<>>])),
            Have = maps:from_list([{string:lowercase(N), I} || #{<<"id">> := I, <<"name">> := N} <- np_db:rows("SELECT id, name FROM categories WHERE kind = $1", [Kind])]),
            {Map, New} = lists:foldl(fun({K, G}, {M, C}) ->
                                             case maps:get(K, Have, undefined) of
                                                 undefined ->
                                                     {ok, 1, _, [{Id}]} = np_db:q("INSERT INTO categories(kind, name) VALUES ($1, $2) RETURNING id", [Kind, G]),
                                                     {M#{K => Id}, C + 1};
                                                 Id -> {M#{K => Id}, C}
                                             end
                                     end, {#{}, 0}, lists:sort(Gs)),
            {fun(I) -> maps:get(string:lowercase(maps:get(<<"group">>, I, <<>>)), Map, null) end, New};
        Id when is_integer(Id), Id > 0 -> {fun(_) -> Id end, 0};
        _ -> {fun(_) -> null end, 0}
    end.

m3u_import(B, U, Ip) ->
    Items = [I || I = #{<<"source">> := S, <<"kind">> := K} <- maps:get(<<"items">>, B, []), is_binary(S), K =:= <<"movie">> orelse K =:= <<"episode">>],
    Items =:= [] andalso err(<<"Choose at least one movie or episode">>),
    R = vod_import(B, Items),
    np_log:act(U, Ip, <<"m3u_import">>, <<"movies">>, null, R),
    R.

vod_import(B, Items) ->
    Bqs = ints(maps:get(<<"bouquet_ids">>, B, [])),
    put(np_vod_servers, ints(maps:get(<<"server_ids">>, B, []))),
    Tmdb = maps:get(<<"tmdb">>, B, true) =:= true andalso np_tmdb:enabled(),
    Movies = [I || I = #{<<"kind">> := <<"movie">>} <- Items],
    Eps = [I || I = #{<<"kind">> := <<"episode">>} <- Items],
    {MCat, NC1} = cat_map(maps:get(<<"movie_category">>, B, <<"group">>), <<"movie">>, Movies),
    {SCat, NC2} = cat_map(maps:get(<<"series_category">>, B, <<"group">>), <<"series">>, Eps),
    Mids = lists:append([movies_batch(Bt, MCat) || Bt <- chunks(Movies)]),
    {Sids, NewS} = series_ids(Eps, SCat),
    EpN = lists:sum([eps_batch(Bt, Sids) || Bt <- chunks(Eps)]),
    Touched = lists:usort(maps:values(Sids)),
    Bqs =/= [] andalso add_bouquets(Bqs, Mids, Touched),
    NoExt = [S || #{<<"source">> := S} <- Items, not has_ext(S)],
    _ = NoExt =/= [] andalso spawn(fun() -> catch fix_containers(NoExt) end),
    _ = Tmdb andalso Mids =/= [] andalso np_tools:tmdb(<<"movie">>, "movies", where(Mids), false),
    _ = Tmdb andalso Touched =/= [] andalso np_tools:tmdb(<<"tv">>, "series", where(Touched), false),
    np_cache:bump(),
    #{<<"movies_added">> => length(Mids), <<"movies_skipped">> => length(Movies) - length(Mids), <<"series_created">> => NewS,
      <<"series_touched">> => length(Touched), <<"episodes_added">> => EpN, <<"episodes_skipped">> => length(Eps) - EpN,
      <<"categories_created">> => NC1 + NC2, <<"tmdb_queued">> => case Tmdb of true -> length(Mids) + length(Touched); false -> 0 end}.

%% ---- Content > Import list: live channels, movies and series of one M3U list ---------------------------------------

%% Kinds: what this admin may add (live: streams, movie: movies, episode: series)
list_preview(B, Kinds) ->
    Kinds =:= [] andalso err(<<"You cannot add live channels, movies or series">>),
    Text = case {maps:get(<<"url">>, B, <<>>), maps:get(<<"text">>, B, <<>>)} of
               {U, _} when is_binary(U), U =/= <<>> -> fetch(string:trim(U));
               {_, T} when is_binary(T), T =/= <<>> -> T;
               _ -> err(<<"Give the list's URL, paste it or choose its file">>)
           end,
    {All, _} = parse(Text, true),
    All =:= [] andalso err(<<"No channel, movie or episode found in this list">>),
    Items = [I || I = #{<<"kind">> := K} <- All, lists:member(K, Kinds)],
    Srcs = [maps:get(<<"source">>, I) || I <- Items],
    Have = sets:from_list([S || #{<<"source">> := S} <- np_db:rows("SELECT source FROM movies WHERE source = ANY($1::text[]) "
                                                                   "UNION SELECT source FROM episodes WHERE source = ANY($1::text[]) "
                                                                   "UNION SELECT s FROM streams, unnest(sources) s WHERE s = ANY($1::text[])", [Srcs])]),
    Out = [I#{<<"exists">> => sets:is_element(maps:get(<<"source">>, I), Have)} || I <- Items],
    Count = fun(K) -> length([x || #{<<"kind">> := K1} <- Out, K1 =:= K]) end,
    Groups = fun(K) -> length(lists:usort([string:lowercase(G) || #{<<"kind">> := K1, <<"group">> := G} <- Out, K1 =:= K, G =/= <<>>])) end,
    #{<<"items">> => Out, <<"live">> => Count(<<"live">>), <<"movies">> => Count(<<"movie">>), <<"episodes">> => Count(<<"episode">>),
      <<"series">> => length(lists:usort([string:lowercase(maps:get(<<"series">>, E)) || E = #{<<"kind">> := <<"episode">>} <- Out])),
      <<"groups">> => #{<<"live">> => Groups(<<"live">>), <<"movie">> => Groups(<<"movie">>), <<"series">> => Groups(<<"episode">>)},
      <<"existing">> => length([x || #{<<"exists">> := true} <- Out]), <<"not_allowed">> => length(All) - length(Items), <<"kinds">> => Kinds}.

%% auto_categories (default on): one category per group of the list, an existing one of the same name and type reused;
%% off: live_category / movie_category / series_category (an id, or "none")
list_import(B, Kinds, U, Ip) ->
    Items = [I || I = #{<<"source">> := S, <<"kind">> := K} <- maps:get(<<"items">>, B, []), is_binary(S), lists:member(K, Kinds)],
    Items =:= [] andalso err(<<"Choose at least one channel, movie or episode">>),
    Auto = maps:get(<<"auto_categories">>, B, true) =/= false,
    Mode = fun(K) -> case Auto of true -> <<"group">>; false -> case maps:get(K, B, <<"none">>) of I when is_integer(I) -> I; _ -> <<"none">> end end end,
    Live = [I || I = #{<<"kind">> := <<"live">>} <- Items],
    Vod = Items -- Live,
    {LCat, NC0} = cat_map(Mode(<<"live_category">>), <<"live">>, Live),
    Srv = ints(maps:get(<<"server_ids">>, B, [])),
    On = maps:get(<<"always_on">>, B, false) =:= true,
    Lids = lists:append([live_batch(Bt, LCat, Srv, On) || Bt <- chunks(Live)]),
    Bqs = ints(maps:get(<<"bouquet_ids">>, B, [])),
    _ = Bqs =/= [] andalso Lids =/= [] andalso
        np_db:q("UPDATE bouquets SET live_ids = live_ids || ARRAY(SELECT x FROM unnest($1::bigint[]) x WHERE NOT x = ANY(live_ids)) WHERE id = ANY($2::bigint[])", [Lids, Bqs]),
    _ = Lids =/= [] andalso spawn(fun() -> catch np_epgmatch:match_streams(Lids) end),
    V = case Vod of
            [] -> #{<<"categories_created">> => 0};
            _ -> vod_import(B#{<<"movie_category">> => Mode(<<"movie_category">>), <<"series_category">> => Mode(<<"series_category">>)}, Vod)
        end,
    np_cache:bump(),
    R = V#{<<"live_added">> => length(Lids), <<"live_skipped">> => length(Live) - length(Lids),
           <<"categories_created">> => NC0 + maps:get(<<"categories_created">>, V, 0)},
    np_log:act(U, Ip, <<"list_import">>, <<"streams">>, null, R),
    R.

%% live channels: on demand unless always_on, on the servers chosen, the list's logo and guide id; a link already used by
%% a channel is skipped
live_batch(Items, Cat, Srv, On) ->
    Rows = [#{<<"name">> => maps:get(<<"name">>, I, <<>>), <<"source">> => maps:get(<<"source">>, I), <<"logo">> => maps:get(<<"logo">>, I, <<>>),
              <<"epg">> => maps:get(<<"epg">>, I, <<>>), <<"cid">> => Cat(I)} || I <- Items],
    {ok, _, _, R} = np_db:q("WITH x AS (SELECT DISTINCT ON (source) * FROM jsonb_to_recordset($1::text::jsonb) AS x(name text, source text, logo text, epg text, cid bigint)) "
                            "INSERT INTO streams(name, sources, logo, epg_channel_id, category_id, always_on, enabled, server_ids) "
                            "SELECT x.name, ARRAY[x.source], coalesce(x.logo, ''), coalesce(x.epg, ''), x.cid, $3, true, CASE WHEN cardinality($2::bigint[]) = 0 THEN ARRAY(SELECT id FROM servers WHERE role = 'main') ELSE $2::bigint[] END FROM x "
                            "WHERE x.name <> '' AND NOT EXISTS (SELECT 1 FROM streams s WHERE x.source = ANY(s.sources)) RETURNING id", [np_util:enc(Rows), Srv, On]),
    [I || {I} <- R].

chunks([]) -> [];
chunks(L) when length(L) =< ?BATCH -> [L];
chunks(L) -> {A, B} = lists:split(?BATCH, L), [A | chunks(B)].

where(Ids) -> ["id = ANY('{", lists:join(",", [integer_to_list(I) || I <- Ids]), "}'::bigint[])"].

movies_batch(Items, Cat) ->
    Rows = [#{<<"name">> => maps:get(<<"name">>, I, <<>>), <<"year">> => maps:get(<<"year">>, I, null), <<"source">> => maps:get(<<"source">>, I),
              <<"container">> => maps:get(<<"container">>, I, <<"mp4">>), <<"poster">> => maps:get(<<"poster">>, I, <<>>), <<"cid">> => Cat(I)} || I <- Items],
    {ok, _, _, R} = np_db:q("WITH x AS (SELECT DISTINCT ON (source) * FROM jsonb_to_recordset($1::text::jsonb) AS x(name text, year int, source text, container text, poster text, cid bigint)) "
                            "INSERT INTO movies(name, year, source, container, poster, category_id, enabled, server_ids) "
                            "SELECT x.name, x.year, x.source, x.container, coalesce(x.poster, ''), x.cid, true, CASE WHEN x.source LIKE '/%' THEN '{}' ELSE $2::bigint[] END FROM x "
                            "WHERE x.name <> '' AND NOT EXISTS (SELECT 1 FROM movies m WHERE m.source = x.source) RETURNING id", [np_util:enc(Rows), servers()]),
    [I || {I} <- R].

%% one series per name: an existing one (same name) or a new one -> {#{lower name => id}, created}
series_ids(Eps, Cat) ->
    ByName = lists:foldl(fun(E, M) -> K = string:lowercase(maps:get(<<"series">>, E)), maps:put(K, maps:get(K, M, E), M) end, #{}, Eps),
    maps:fold(fun(K, E, {M, N}) ->
                      case np_db:row("SELECT id FROM series WHERE lower(name) = $1 ORDER BY id LIMIT 1", [K]) of
                          #{<<"id">> := Id} -> {M#{K => Id}, N};
                          undefined ->
                              {ok, 1, _, [{Id}]} = np_db:q("INSERT INTO series(name, poster, category_id, enabled) VALUES ($1, $2, $3, true) RETURNING id",
                                                           [maps:get(<<"series">>, E), maps:get(<<"poster">>, E, <<>>), Cat(E)]),
                              {M#{K => Id}, N + 1}
                      end
              end, {#{}, 0}, ByName).

eps_batch(Items, Sids) ->
    Rows = [#{<<"sid">> => maps:get(string:lowercase(maps:get(<<"series">>, I)), Sids), <<"season">> => maps:get(<<"season">>, I),
              <<"episode">> => maps:get(<<"episode">>, I), <<"title">> => maps:get(<<"name">>, I, <<>>), <<"source">> => maps:get(<<"source">>, I),
              <<"container">> => maps:get(<<"container">>, I, <<"mp4">>)} || I <- Items],
    case np_db:q("INSERT INTO episodes(series_id, season, episode, title, source, container, enabled, server_ids) "
                 "SELECT x.sid, x.season, x.episode, x.title, x.source, x.container, true, CASE WHEN x.source LIKE '/%' THEN '{}' ELSE $2::bigint[] END "
                 "FROM jsonb_to_recordset($1::text::jsonb) AS x(sid bigint, season int, episode int, title text, source text, container text) "
                 "WHERE NOT EXISTS (SELECT 1 FROM episodes e WHERE e.source = x.source) ON CONFLICT DO NOTHING", [np_util:enc(Rows), servers()]) of
        {ok, N} -> N;
        _ -> 0
    end.

servers() -> case get(np_vod_servers) of L when is_list(L) -> L; _ -> [] end.

add_bouquets(Bqs, Mids, Sids) ->
    np_db:q("UPDATE bouquets SET movie_ids = movie_ids || ARRAY(SELECT x FROM unnest($1::bigint[]) x WHERE NOT x = ANY(movie_ids)), "
            "series_ids = series_ids || ARRAY(SELECT x FROM unnest($2::bigint[]) x WHERE NOT x = ANY(series_ids)) WHERE id = ANY($3::bigint[])",
            [Mids, Sids, Bqs]),
    true.

%% ---- a whole season --------------------------------------------------------------------------------------------

%% video files of a folder on a server (the watch folders' scan)
files(B) ->
    Srv = np_util:int(maps:get(<<"server_id">>, B, 0), 0),
    Path = string:trim(np_util:bin(maps:get(<<"path">>, B, <<>>))),
    (Srv > 0 andalso Path =/= <<>>) orelse err(<<"Choose the server and the folder">>),
    case np_cluster:node_call(Srv, "/scan", #{<<"path">> => Path, <<"exts">> => ?VIDEO}, 60000) of
        {200, Body} ->
            Fs = case json:decode(Body) of #{<<"files">> := L} when is_list(L) -> L; _ -> [] end,
            Have = have([maps:get(<<"path">>, F) || F <- Fs, is_map(F)], Srv),
            lists:sort(fun(A, C) -> natural(maps:get(<<"path">>, A)) =< natural(maps:get(<<"path">>, C)) end,
                       [(maps:with([<<"path">>, <<"size">>], F))#{<<"exists">> => sets:is_element(maps:get(<<"path">>, F), Have)} || F <- Fs, is_map(F)]);
        {error, _} -> err(<<"The server did not answer (is it online?)">>);
        {_, Body} -> err(try maps:get(<<"error">>, json:decode(Body)) catch _:_ -> <<"The folder could not be read">> end)
    end.

%% "Ep 2" before "Ep 10"
natural(B) -> [case re:run(P, "^\\d+$") of {match, _} -> {0, binary_to_integer(P)}; _ -> {1, string:lowercase(P)} end
               || P <- re:split(B, "(\\d+)", [{return, binary}, trim]), P =/= <<>>].

season_bulk(Sid, B, U) ->
    Series = case np_db:row("SELECT name FROM series WHERE id = $1", [Sid]) of undefined -> err(<<"Series not found">>); Sr -> Sr end,
    Srv = case np_util:int(maps:get(<<"server_id">>, B, 0), 0) of 0 -> null; S -> S end,
    Sids = case Srv of null -> ints(maps:get(<<"server_ids">>, B, [])); _ -> [] end,
    Rows0 = [#{<<"season">> => Se, <<"episode">> => Ep, <<"title">> => np_util:bin(maps:get(<<"title">>, I, <<>>)), <<"source">> => Src}
             || I <- maps:get(<<"items">>, B, []), is_map(I), Src <- [string:trim(np_util:bin(maps:get(<<"source">>, I, <<>>)))], Src =/= <<>>,
                Se <- [np_util:int(maps:get(<<"season">>, I, 1), -1)], Ep <- [np_util:int(maps:get(<<"episode">>, I, 0), -1)], Se >= 0, Ep > 0],
    Rows0 =:= [] andalso err(<<"No episode to add">>),
    %% the real container of every file (read on its server) / link (its extension, else its first bytes)
    Cs = containers([maps:get(<<"source">>, R) || R <- Rows0], Srv, true),
    Rows = [R#{<<"container">> => element(1, maps:get(maps:get(<<"source">>, R), Cs))} || R <- Rows0],
    length(lists:usort([{maps:get(<<"season">>, R), maps:get(<<"episode">>, R)} || R <- Rows])) =:= length(Rows)
        orelse err(<<"Two episodes have the same number">>),
    %% files / links already added (any series) are skipped
    {ok, N, _, Ids} = np_db:q("INSERT INTO episodes(series_id, season, episode, title, source, container, server_id, server_ids, enabled) "
                              "SELECT $1, x.season, x.episode, x.title, x.source, x.container, $3, $4, true "
                              "FROM jsonb_to_recordset($2::text::jsonb) AS x(season int, episode int, title text, source text, container text) "
                              "WHERE NOT EXISTS (SELECT 1 FROM episodes e WHERE e.source = x.source AND (e.server_id IS NOT DISTINCT FROM $3 OR $3 IS NULL OR e.server_id IS NULL)) "
                              "ON CONFLICT DO NOTHING RETURNING id", [Sid, np_util:enc(Rows), Srv, Sids]),
    np_cache:bump(),
    Tmdb = maps:get(<<"tmdb">>, B, false) =:= true andalso np_tmdb:enabled() andalso N > 0,
    %% XC VM "Add series name" / "Add episode number": "Show - S01E05 - " before the title (the TMDB one when it is added)
    Prefix = fun(Se, Ep) -> iolist_to_binary([[[maps:get(<<"name">>, Series), " - "] || maps:get(<<"name_series">>, B, false) =:= true],
                                              [[io_lib:format("S~2..0BE~2..0B", [Se, Ep]), " - "] || maps:get(<<"name_number">>, B, false) =:= true]]) end,
    New = [I || {I} <- Ids],
    Name = fun() -> name_episodes(New, Prefix) end,
    _ = case Tmdb of
            true -> spawn(fun() -> catch np_tmdb:fill_series(Sid, false), catch Name() end);
            false -> Name()
        end,
    np_log:act(U, <<>>, <<"season_add">>, <<"series">>, Sid, #{<<"added">> => N}),
    #{<<"added">> => N, <<"skipped">> => length(Rows) - N, <<"ids">> => [I || {I} <- Ids], <<"tmdb">> => Tmdb}.

name_episodes([], _) -> ok;
name_episodes(Ids, Prefix) ->
    Rows = [#{<<"id">> => I, <<"t">> => P} || #{<<"id">> := I, <<"season">> := Se, <<"episode">> := Ep} <- np_db:rows("SELECT id, season, episode FROM episodes WHERE id = ANY($1::bigint[])", [Ids]),
                                            P <- [Prefix(Se, Ep)], P =/= <<>>],
    _ = Rows =/= [] andalso
        np_db:q("UPDATE episodes e SET title = CASE WHEN e.title = '' THEN regexp_replace(x.t, ' - $', '') ELSE x.t || e.title END "
                "FROM jsonb_to_recordset($1::text::jsonb) AS x(id bigint, t text) WHERE e.id = x.id", [np_util:enc(Rows)]) =/= x,
    np_cache:bump().

%% ---- container read from the file or the link ("Auto") -----------------------------------------------------------

%% {Container, How}: How = file (read from the file on its server), link (read from the link's first bytes), name (extension)
container(Src, Srv) -> maps:get(Src, containers([Src], Srv, false), {<<"mp4">>, <<"name">>}).

%% the form's live check: {source, server_id} -> {container, how}
detect(B) ->
    Src = string:trim(np_util:bin(maps:get(<<"source">>, B, <<>>))),
    Src =:= <<>> andalso err(<<"Enter the source first">>),
    {C, How} = container(Src, case np_util:int(maps:get(<<"server_id">>, B, 0), 0) of 0 -> null; S -> S end),
    #{<<"container">> => C, <<"how">> => How}.

%% #{Source => {Container, How}}. Local files: read by the engine of their server (no server: every server, the first that has the
%% file); links: read by the main server's engine (first 64 KB), Fast = a link with a video extension is trusted without reading it
containers(Srcs0, Srv, Fast) ->
    Srcs = lists:usort([S || S <- Srcs0, is_binary(S), S =/= <<>>]),
    {Files, Links} = lists:partition(fun(S) -> binary:first(S) =:= $/ end, Srcs),
    ToRead = [L || L <- Links, not (Fast andalso has_ext(L))],
    Read = maps:merge(read_files(Files, Srv), read(main(), ToRead)),
    maps:from_list([{S, case maps:get(S, Read, <<>>) of
                            <<>> -> {ext(S), <<"name">>};
                            C -> {C, case binary:first(S) of $/ -> <<"file">>; _ -> <<"link">> end}
                        end} || S <- Srcs]).

read_files([], _) -> #{};
read_files(Files, Srv) when is_integer(Srv) -> read(Srv, Files);
read_files(Files, _) ->
    lists:foldl(fun(#{<<"id">> := Id}, Acc) ->
                        case [F || F <- Files, not maps:is_key(F, Acc)] of
                            [] -> Acc;
                            Left -> maps:merge(Acc, read(Id, Left))
                        end
                end, #{}, np_db:rows("SELECT id FROM servers ORDER BY (role = 'main') DESC, id", [])).

%% #{Path => container} of what the engine could read (it reads 8 at a time, a link at most 12 s)
read(_, []) -> #{};
read(null, _) -> #{};
read(Srv, Paths) ->
    case np_cluster:node_call(Srv, "/sniff", #{<<"paths">> => Paths}, 15000 + 12000 * ((length(Paths) + 7) div 8)) of
        {200, Body} ->
            case catch json:decode(Body) of
                #{<<"files">> := M} when is_map(M) ->
                    maps:from_list([{P, C} || {P, #{<<"container">> := C}} <- maps:to_list(M), is_binary(C), C =/= <<>>]);
                _ -> #{}
            end;
        _ -> #{}
    end.

main() -> np_db:val("SELECT id FROM servers WHERE role = 'main' ORDER BY id LIMIT 1", []).

ext(Src) ->
    case filename:extension(hd(binary:split(Src, [<<"?">>, <<"#">>]))) of
        <<".", E/binary>> -> L = string:lowercase(E), case lists:member(L, ?VIDEO) of true -> L; false -> <<"mp4">> end;
        _ -> <<"mp4">>
    end.

has_ext(Src) ->
    case filename:extension(hd(binary:split(Src, [<<"?">>, <<"#">>]))) of
        <<".", E/binary>> -> lists:member(string:lowercase(E), ?VIDEO);
        _ -> false
    end.

%% M3U links without an extension: their real container once imported
fix_containers(Srcs) ->
    lists:foreach(fun(Bt) ->
                          Cs = containers(Bt, null, false),
                          Rows = [#{<<"s">> => S, <<"c">> => C} || {S, {C, How}} <- maps:to_list(Cs), How =/= <<"name">>],
                          Rows =/= [] andalso
                              [np_db:q(["UPDATE ", T, " t SET container = x.c FROM jsonb_to_recordset($1::text::jsonb) AS x(s text, c text) "
                                        "WHERE t.source = x.s AND t.container <> x.c"], [np_util:enc(Rows)]) || T <- ["movies", "episodes"]]
                  end, chunks(Srcs)),
    np_cache:bump().

%% ---- bouquets of one movie / series (form) ---------------------------------------------------------------------

col(<<"streams">>) -> "live_ids";
col(<<"movies">>) -> "movie_ids";
col(<<"series">>) -> "series_ids".

bouquets(Res, Id) ->
    [I || #{<<"id">> := I} <- np_db:rows(["SELECT id FROM bouquets WHERE $1::bigint = ANY(", col(Res), ") ORDER BY id"], [Id])].

set_bouquets(Res, Id, Bqs0) ->
    C = col(Res),
    Bqs = ints(Bqs0),
    np_db:q(["UPDATE bouquets SET ", C, " = array_remove(", C, ", $1::bigint) WHERE $1::bigint = ANY(", C, ") AND NOT id = ANY($2::bigint[])"], [Id, Bqs]),
    np_db:q(["UPDATE bouquets SET ", C, " = ", C, " || $1::bigint WHERE id = ANY($2::bigint[]) AND NOT $1::bigint = ANY(", C, ")"], [Id, Bqs]),
    np_cache:bump(),
    bouquets(Res, Id).

%% ---- XC VM forms: server file browser, already added, folder import ------------------------------------------------

%% one folder of a server: sub folders, video and subtitle files
browse(B) ->
    Srv = np_util:int(maps:get(<<"server_id">>, B, 0), 0),
    Srv > 0 orelse err(<<"Choose the server">>),
    Path = case string:trim(np_util:bin(maps:get(<<"path">>, B, <<>>))) of <<>> -> <<"/">>; P -> P end,
    case np_cluster:node_call(Srv, "/ls", #{<<"path">> => Path}, 30000) of
        {200, Body} ->
            R = json:decode(Body),
            Fs = maps:get(<<"files">>, R, []),
            Have = have([maps:get(<<"path">>, F) || F <- Fs, maps:get(<<"kind">>, F, <<>>) =:= <<"video">>], Srv),
            R#{<<"files">> => [F#{<<"exists">> => sets:is_element(maps:get(<<"path">>, F), Have)} || F <- Fs]};
        {error, _} -> err(<<"The server did not answer (is it online?)">>);
        {_, Body} -> err(try maps:get(<<"error">>, json:decode(Body)) catch _:_ -> <<"The folder could not be read">> end)
    end.

%% created channel folder: what the engine plays from it on that server, in order (sub folders included)
folder_items(B) ->
    Srv = np_util:int(maps:get(<<"server_id">>, B, 0), 0),
    Srv > 0 orelse err(<<"Choose the server">>),
    Path = string:trim(np_util:bin(maps:get(<<"path">>, B, <<>>))),
    case Path of <<"/", _/binary>> -> ok; _ -> err(<<"Write the folder's full path, like /home/vod/Series">>) end,
    case np_cluster:node_call(Srv, "/folder_items", #{<<"path">> => Path}, 60000) of
        {200, Body} -> json:decode(Body);
        {error, _} -> err(<<"The server did not answer (is it online?)">>);
        {_, Body} -> err(try maps:get(<<"error">>, json:decode(Body)) catch _:_ -> <<"The folder could not be read">> end)
    end.

%% sources already used by a movie or an episode (on this server for files)
have([], _) -> sets:new();
have(Paths, Srv) ->
    sets:from_list([S || #{<<"source">> := S} <- np_db:rows("SELECT source FROM movies WHERE source = ANY($1::text[]) AND (server_id IS NULL OR $2::bigint IS NULL OR server_id = $2) "
                                                            "UNION SELECT source FROM episodes WHERE source = ANY($1::text[]) AND (server_id IS NULL OR $2::bigint IS NULL OR server_id = $2)",
                                                            [Paths, Srv])]).

exists(B) ->
    Srcs = [S || S <- [string:trim(np_util:bin(X)) || X <- maps:get(<<"sources">>, B, []), is_binary(X)], S =/= <<>>],
    Srv = case np_util:int(maps:get(<<"server_id">>, B, 0), 0) of 0 -> null; S -> S end,
    sets:to_list(have(Srcs, Srv)).

%% what a folder import would find: the videos directly in the folder, the ones in its sub folders, and those already added
folder_preview(B) ->
    Srv = np_util:int(maps:get(<<"server_id">>, B, 0), 0),
    Path = string:trim(np_util:bin(maps:get(<<"path">>, B, <<>>)), trailing, "/ "),
    (Srv > 0 andalso Path =/= <<>>) orelse err(<<"Choose the server and the folder">>),
    case np_cluster:node_call(Srv, "/scan", #{<<"path">> => Path}, 60000) of
        {200, Body} ->
            Fs = [P || #{<<"path">> := P} <- maps:get(<<"files">>, json:decode(Body), [])],
            {Direct, Sub} = lists:partition(fun(P) -> filename:dirname(P) =:= Path end, Fs),
            Have = have(Fs, Srv),
            Known = fun(L) -> length([P || P <- L, sets:is_element(P, Have)]) end,
            Skip = byte_size(Path) + 1,
            Dirs = lists:usort([hd(binary:split(binary:part(P, Skip, byte_size(P) - Skip), <<"/">>)) || P <- Sub]),
            #{<<"direct">> => length(Direct), <<"sub">> => length(Sub), <<"sub_folders">> => length(Dirs),
              <<"direct_exists">> => Known(Direct), <<"sub_exists">> => Known(Sub)};
        {error, _} -> err(<<"The server did not answer (is it online?)">>);
        {_, Body} -> err(try maps:get(<<"error">>, json:decode(Body)) catch _:_ -> <<"The folder could not be read">> end)
    end.

%% XC VM "Import" mode of Add movie / Add series: a folder (recursive or not) imported once, through a one-time watch folder
folder_import(B, U) ->
    Srv = np_util:int(maps:get(<<"server_id">>, B, 0), 0),
    Path = string:trim(np_util:bin(maps:get(<<"path">>, B, <<>>)), trailing, "/ "),
    (Srv > 0 andalso Path =/= <<>>) orelse err(<<"Choose the server and the folder">>),
    Kind = case maps:get(<<"kind">>, B, <<"movie">>) of <<"series">> -> <<"series">>; _ -> <<"movie">> end,
    np_db:val("SELECT 1 FROM watch_folders WHERE server_id = $1 AND rtrim(path, '/') = $2 AND kind = $3 AND enabled", [Srv, Path, Kind]) =:= 1
        andalso err(<<"This folder is already watched (Watch folders)">>),
    Cat = case np_util:int(maps:get(<<"category_id">>, B, 0), 0) of 0 -> err(<<"Choose the category">>); C -> C end,
    Row = #{<<"name">> => <<"Import: ", Path/binary>>, <<"server_id">> => Srv, <<"path">> => Path, <<"kind">> => Kind,
            <<"category_id">> => Cat, <<"fb_category_id">> => Cat, <<"bouquet_ids">> => ints(maps:get(<<"bouquet_ids">>, B, [])),
            <<"fb_bouquet_ids">> => ints(maps:get(<<"bouquet_ids">>, B, [])),
            <<"use_tmdb">> => maps:get(<<"disable_tmdb">>, B, false) =/= true, <<"ignore_no_match">> => maps:get(<<"skip_no_match">>, B, true) =:= false,
            <<"recursive">> => maps:get(<<"recursive">>, B, true) =/= false, <<"language">> => np_util:bin(maps:get(<<"language">>, B, <<>>)),
            <<"once">> => true, <<"enabled">> => true},
    {ok, J} = np_crud:create(np_crud:spec(<<"watch_folders">>), Row),
    Id = maps:get(<<"id">>, json:decode(J)),
    np_watch:scan_now(Id),
    np_log:act(U, <<>>, <<"folder_import">>, <<"watch_folders">>, Id, Row),
    #{<<"id">> => Id}.
