-module(np_tmdb).
-export([search/3, search/4, details/2, details/3, best/4, season/3, season_full/3, enabled/0, save/4, fill_series/2]).

%% Lang: TMDB language (e.g. fr-CA) of a title or forced by a watch folder; <<>> = the panel setting

%% TMDB v3 REST: the admin's v3 API key (query param) or v4 read token (Bearer)
-define(BASE, "https://api.themoviedb.org/3").
-define(IMG, <<"https://image.tmdb.org/t/p/w500">>).
-define(BIG, <<"https://image.tmdb.org/t/p/w1280">>).

%% what details/3 writes into movies / series (XC VM / XUI movie_properties)
-define(MOVIE_COLS, ["poster", "plot", "year", "rating", "genre", "duration_min", "original_name", "backdrop", "trailer", "cast_names", "director",
                     "release_date", "country", "age_rating"]).
-define(SERIES_COLS, ["poster", "plot", "year", "rating", "genre", "episode_run_time", "original_name", "backdrop", "trailer", "cast_names", "director",
                      "release_date", "country", "age_rating"]).

lang(L0) when is_binary(L0), L0 =/= <<>> -> L0;
lang(_) -> case np_util:ss(<<"tmdb_language">>) of <<>> -> <<"en-US">>; L -> L end.

req(Path, Params, Lang0) ->
    Key = np_util:ss(<<"tmdb_api_key">>),
    Key =:= <<>> andalso throw(<<"Add your TMDB API key in Settings > Integrations first">>),
    Bearer = byte_size(Key) > 60,
    Q0 = [{"language", lang(Lang0)} | Params] ++ case Bearer of true -> []; false -> [{"api_key", Key}] end,
    Url = os:getenv("NP_TMDB_BASE", ?BASE) ++ Path ++ "?" ++ uri_string:compose_query([{K, np_util:bin(V)} || {K, V} <- Q0]),
    Hdr = [{"accept", "application/json"}] ++ case Bearer of true -> [{"authorization", "Bearer " ++ binary_to_list(Key)}]; false -> [] end,
    case httpc:request(get, {Url, Hdr}, [{timeout, 10000}, {connect_timeout, 5000}], [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, B}} -> json:decode(B);
        {ok, {{_, 401, _}, _, _}} -> throw(<<"TMDB rejected the API key">>);
        {ok, {{_, C, _}, _, _}} -> throw(<<"TMDB error ", (integer_to_binary(C))/binary>>);
        _ -> throw(<<"TMDB is not reachable">>)
    end.

img(P) -> img(?IMG, P).
img(_, null) -> <<>>;
img(_, <<>>) -> <<>>;
img(Base, P) -> <<Base/binary, P/binary>>.

year(D) when is_binary(D), byte_size(D) >= 4 -> binary_to_integer(binary:part(D, 0, 4));
year(_) -> null.

g(K, M) -> case maps:get(K, M, null) of null -> <<>>; V -> V end.

search(Type, Q, Year) -> search(Type, Q, Year, <<>>).
search(Type, Q, Year, Lang) ->
    {Path, Tk, Dk, Yk} = case Type of
                             <<"tv">> -> {"/search/tv", <<"name">>, <<"first_air_date">>, "first_air_date_year"};
                             _ -> {"/search/movie", <<"title">>, <<"release_date">>, "year"}
                         end,
    P = [{"query", Q}] ++ case Year of <<>> -> []; undefined -> []; Y -> [{Yk, Y}] end,
    #{<<"results">> := Rs} = req(Path, P, Lang),
    [#{<<"id">> => maps:get(<<"id">>, R), <<"title">> => g(Tk, R), <<"year">> => year(maps:get(Dk, R, null)),
       <<"poster">> => img(maps:get(<<"poster_path">>, R, null)), <<"overview">> => g(<<"overview">>, R)} || R <- lists:sublist(Rs, 10)].

details(Type, Id) -> details(Type, Id, <<>>).
details(Type, Id, Lang0) ->
    Lang = lang(Lang0),
    Vids = {"include_video_language", <<(binary:part(Lang, 0, min(2, byte_size(Lang))))/binary, ",en,null">>},
    Path = binary_to_list(np_util:bin(Id)),
    case Type of
        <<"tv">> ->
            M = req("/tv/" ++ Path, [{"append_to_response", "videos,credits,content_ratings"}, Vids], Lang),
            Run = case maps:get(<<"episode_run_time">>, M, []) of [R | _] -> R; _ -> null end,
            maps:merge(common(M), #{
                <<"name">> => g(<<"name">>, M), <<"original_name">> => g(<<"original_name">>, M), <<"year">> => year(maps:get(<<"first_air_date">>, M, null)),
                <<"release_date">> => g(<<"first_air_date">>, M), <<"duration_min">> => Run, <<"episode_run_time">> => Run,
                <<"director">> => names(maps:get(<<"created_by">>, M, [])),
                <<"age_rating">> => cert([{g(<<"iso_3166_1">>, R), g(<<"rating">>, R)} || R <- res(<<"content_ratings">>, M)], Lang),
                <<"seasons">> => [#{<<"season">> => maps:get(<<"season_number">>, S), <<"episodes">> => maps:get(<<"episode_count">>, S, 0),
                                    <<"name">> => g(<<"name">>, S), <<"overview">> => g(<<"overview">>, S),
                                    <<"poster">> => img(maps:get(<<"poster_path">>, S, null)), <<"air_date">> => g(<<"air_date">>, S)}
                                  || S <- maps:get(<<"seasons">>, M, []), maps:get(<<"season_number">>, S, 0) > 0]});
        _ ->
            M = req("/movie/" ++ Path, [{"append_to_response", "videos,credits,release_dates"}, Vids], Lang),
            Crew = maps:get(<<"crew">>, maps:get(<<"credits">>, M, #{}), []),
            maps:merge(common(M), #{
                <<"name">> => g(<<"title">>, M), <<"original_name">> => g(<<"original_title">>, M), <<"year">> => year(maps:get(<<"release_date">>, M, null)),
                <<"release_date">> => g(<<"release_date">>, M), <<"duration_min">> => maps:get(<<"runtime">>, M, null),
                <<"director">> => names([C || C <- Crew, maps:get(<<"job">>, C, null) =:= <<"Director">>]),
                <<"age_rating">> => cert([{g(<<"iso_3166_1">>, R), first_cert(maps:get(<<"release_dates">>, R, []))} || R <- res(<<"release_dates">>, M)], Lang)})
    end.

common(M) ->
    #{<<"plot">> => g(<<"overview">>, M), <<"poster">> => img(maps:get(<<"poster_path">>, M, null)), <<"rating">> => round1(maps:get(<<"vote_average">>, M, null)),
      <<"genre">> => genres(M), <<"genre_ids">> => genre_ids(M), <<"tmdb_id">> => maps:get(<<"id">>, M),
      <<"backdrop">> => img(?BIG, maps:get(<<"backdrop_path">>, M, null)), <<"trailer">> => trailer(res(<<"videos">>, M)),
      <<"cast_names">> => names(lists:sublist(maps:get(<<"cast">>, maps:get(<<"credits">>, M, #{}), []), 10)),
      <<"country">> => names(maps:get(<<"production_countries">>, M, []))}.

res(K, M) -> case maps:get(K, M, #{}) of #{<<"results">> := R} when is_list(R) -> R; _ -> [] end.

names(L) -> iolist_to_binary(lists:join(<<", ">>, [N || #{<<"name">> := N} <- L, is_binary(N), N =/= <<>>])).

%% YouTube key of the trailer (a teaser when there is no trailer)
trailer(Vs) ->
    Yt = [V || V = #{<<"site">> := <<"YouTube">>} <- Vs],
    case [maps:get(<<"key">>, V) || V <- Yt, maps:get(<<"type">>, V, null) =:= <<"Trailer">>] ++ [maps:get(<<"key">>, V) || V <- Yt] of
        [K | _] -> K;
        [] -> <<>>
    end.

%% age rating of the language's country (fr-CA -> CA), else the US one
cert(L, Lang) ->
    Region = case binary:split(Lang, <<"-">>) of [_, R] -> string:uppercase(R); _ -> <<"US">> end,
    case [C || {R, C} <- L, R =:= Region, C =/= <<>>] ++ [C || {<<"US">>, C} <- L, C =/= <<>>] of [C | _] -> C; [] -> <<>> end.

first_cert(Ds) -> case [C || #{<<"certification">> := C} <- Ds, is_binary(C), C =/= <<>>] of [C | _] -> C; [] -> <<>> end.

genre_ids(M) -> [maps:get(<<"id">>, G) || G <- maps:get(<<"genres">>, M, [])].

genres(M) -> iolist_to_binary(lists:join(<<", ">>, [maps:get(<<"name">>, G) || G <- maps:get(<<"genres">>, M, [])])).

round1(null) -> null;
round1(V) when is_number(V) -> round(V * 10) / 10.

rate(V) when is_number(V), V > 0 -> round1(V);
rate(_) -> null.

enabled() -> np_util:ss(<<"tmdb_api_key">>) =/= <<>>.

%% best match details for an automatic import (undefined when nothing fits)
best(Type, Title, Year, Lang) ->
    try
        case search(Type, Title, case Year of null -> <<>>; undefined -> <<>>; Y -> np_util:bin(Y) end, Lang) of
            [] when Year =/= null, Year =/= undefined -> best(Type, Title, null, Lang);
            [#{<<"id">> := Id} | _] -> details(Type, Id, Lang);
            [] -> undefined
        end
    catch _:_ -> undefined
    end.

%% episode titles / plots / runtimes / images of one season: #{EpisodeNumber => Map}
season(TvId, Season, Lang) -> element(2, season_full(TvId, Season, Lang)).

%% {season info | undefined, episodes}
season_full(TvId, Season, Lang) ->
    try
        M = req("/tv/" ++ integer_to_list(TvId) ++ "/season/" ++ integer_to_list(Season), [], Lang),
        {#{<<"season">> => Season, <<"name">> => g(<<"name">>, M), <<"overview">> => g(<<"overview">>, M),
           <<"poster">> => img(maps:get(<<"poster_path">>, M, null)), <<"air_date">> => g(<<"air_date">>, M)},
         maps:from_list([{maps:get(<<"episode_number">>, E), #{<<"title">> => g(<<"name">>, E), <<"plot">> => g(<<"overview">>, E),
                                                              <<"duration_min">> => maps:get(<<"runtime">>, E, null), <<"image">> => img(maps:get(<<"still_path">>, E, null)),
                                                              <<"rating">> => rate(maps:get(<<"vote_average">>, E, null)), <<"release_date">> => g(<<"air_date">>, E)}}
                         || E <- maps:get(<<"episodes">>, M, [])])}
    catch _:_ -> {undefined, #{}}
    end.

%% writes TMDB details into a movie / series row: Refresh = TMDB wins when it has a value, else only the empty fields are filled
save(T, Id, D = #{<<"tmdb_id">> := Tid}, Refresh) ->
    Cols = case T of "movies" -> ?MOVIE_COLS; _ -> ?SERIES_COLS end,
    np_db:q(iolist_to_binary(["UPDATE ", T, " t SET tmdb_id = $2, ", lists:join(", ", [set(C, "t", Refresh) || C <- Cols]),
                              " FROM jsonb_populate_record(NULL::", T, ", $3::jsonb) r WHERE t.id = $1"]),
            [Id, Tid, np_util:enc(maps:with([list_to_binary(C) || C <- Cols], D))]),
    T =:= "series" andalso save_seasons(Id, maps:get(<<"seasons">>, D, [])),
    ok.

set(C, A, true) -> [C, " = CASE WHEN coalesce(r.", C, "::text, '') IN ('', '0') THEN ", A, ".", C, " ELSE r.", C, " END"];
set(C, A, false) -> [C, " = CASE WHEN coalesce(", A, ".", C, "::text, '') IN ('', '0') THEN r.", C, " ELSE ", A, ".", C, " END"].

save_seasons(_, []) -> ok;
save_seasons(Sid, Seasons) ->
    np_db:q("INSERT INTO seasons(series_id, season, name, overview, poster, air_date) "
            "SELECT $1, x.season, coalesce(x.name, ''), coalesce(x.overview, ''), coalesce(x.poster, ''), coalesce(x.air_date, '') "
            "FROM jsonb_to_recordset($2::jsonb) x(season int, name text, overview text, poster text, air_date text) "
            "ON CONFLICT (series_id, season) DO UPDATE SET "
            "name = CASE WHEN EXCLUDED.name = '' THEN seasons.name ELSE EXCLUDED.name END, "
            "overview = CASE WHEN EXCLUDED.overview = '' THEN seasons.overview ELSE EXCLUDED.overview END, "
            "poster = CASE WHEN EXCLUDED.poster = '' THEN seasons.poster ELSE EXCLUDED.poster END, "
            "air_date = CASE WHEN EXCLUDED.air_date = '' THEN seasons.air_date ELSE EXCLUDED.air_date END",
            [Sid, np_util:enc(Seasons)]),
    ok.

%% a series, its seasons and the episodes already added, from TMDB (matched by name / year when it has no TMDB id yet)
fill_series(Sid, Refresh) ->
    S = np_db:row("SELECT id, name, year, tmdb_id, tmdb_language FROM series WHERE id = $1", [Sid]),
    S =:= undefined andalso throw(<<"Series not found">>),
    Lang = maps:get(<<"tmdb_language">>, S),
    D = case maps:get(<<"tmdb_id">>, S) of
            Tv0 when is_integer(Tv0) -> details(<<"tv">>, Tv0, Lang);
            _ -> best(<<"tv">>, maps:get(<<"name">>, S), maps:get(<<"year">>, S), Lang)
        end,
    is_map(D) orelse throw(<<"No TMDB match: pick it with the TMDB search in the series form first">>),
    save("series", Sid, D, Refresh),
    Tv = maps:get(<<"tmdb_id">>, D),
    Seasons = [Se || #{<<"season">> := Se} <- np_db:rows("SELECT DISTINCT season FROM episodes WHERE series_id = $1 ORDER BY season", [Sid])],
    N = lists:sum([fill_season(Sid, Tv, Se, Refresh, Lang) || Se <- Seasons]),
    np_cache:bump(),
    #{<<"tmdb_id">> => Tv, <<"name">> => maps:get(<<"name">>, D), <<"seasons">> => length(Seasons), <<"episodes">> => N}.

fill_season(Sid, Tv, Se, Refresh, Lang) ->
    case season_full(Tv, Se, Lang) of
        {undefined, _} -> 0;
        {Meta, Eps} ->
            save_seasons(Sid, [Meta]),
            Rows = [E#{<<"episode">> => N} || {N, E} <- maps:to_list(Eps)],
            Cols = ["title", "plot", "duration_min", "image", "rating", "release_date"],
            case np_db:q(iolist_to_binary(["UPDATE episodes e SET ", lists:join(", ", [set(C, "e", Refresh) || C <- Cols]),
                                           " FROM jsonb_to_recordset($3::jsonb) r(episode int, title text, plot text, duration_min int, image text, rating numeric, release_date text) "
                                           "WHERE e.series_id = $1 AND e.season = $2 AND e.episode = r.episode"]),
                         [Sid, Se, np_util:enc(Rows)]) of
                {ok, Cnt} when is_integer(Cnt) -> Cnt;
                _ -> 0
            end
    end.
