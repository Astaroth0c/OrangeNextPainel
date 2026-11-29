-module(np_tmdb).
-export([search/3, details/2, details/3, best/4, season/3, enabled/0]).

%% Lang: TMDB language (e.g. fr-CA) forced by a watch folder; <<>> = the panel setting

%% TMDB v3 REST: the admin's v3 API key (query param) or v4 read token (Bearer)
-define(BASE, "https://api.themoviedb.org/3").
-define(IMG, <<"https://image.tmdb.org/t/p/w500">>).

req(Path, Params, Lang0) ->
    Key = np_util:ss(<<"tmdb_api_key">>),
    Key =:= <<>> andalso throw(<<"Add your TMDB API key in Settings > Integrations first">>),
    Lang = case Lang0 of
               L0 when is_binary(L0), L0 =/= <<>> -> L0;
               _ -> case np_util:ss(<<"tmdb_language">>) of <<>> -> <<"en-US">>; L -> L end
           end,
    Bearer = byte_size(Key) > 60,
    Q0 = [{"language", Lang} | Params] ++ case Bearer of true -> []; false -> [{"api_key", Key}] end,
    Url = ?BASE ++ Path ++ "?" ++ uri_string:compose_query([{K, np_util:bin(V)} || {K, V} <- Q0]),
    Hdr = [{"accept", "application/json"}] ++ case Bearer of true -> [{"authorization", "Bearer " ++ binary_to_list(Key)}]; false -> [] end,
    case httpc:request(get, {Url, Hdr}, [{timeout, 10000}, {connect_timeout, 5000}], [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, B}} -> json:decode(B);
        {ok, {{_, 401, _}, _, _}} -> throw(<<"TMDB rejected the API key">>);
        {ok, {{_, C, _}, _, _}} -> throw(<<"TMDB error ", (integer_to_binary(C))/binary>>);
        _ -> throw(<<"TMDB is not reachable">>)
    end.

img(null) -> <<>>;
img(<<>>) -> <<>>;
img(P) -> <<?IMG/binary, P/binary>>.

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
details(Type, Id, Lang) ->
    IdB = np_util:bin(Id),
    case Type of
        <<"tv">> ->
            M = req("/tv/" ++ binary_to_list(IdB), [], Lang),
            Run = case maps:get(<<"episode_run_time">>, M, []) of [R | _] -> R; _ -> null end,
            #{<<"name">> => g(<<"name">>, M), <<"plot">> => g(<<"overview">>, M), <<"poster">> => img(maps:get(<<"poster_path">>, M, null)),
              <<"year">> => year(maps:get(<<"first_air_date">>, M, null)), <<"rating">> => round1(maps:get(<<"vote_average">>, M, null)),
              <<"genre">> => genres(M), <<"genre_ids">> => genre_ids(M), <<"duration_min">> => Run, <<"tmdb_id">> => maps:get(<<"id">>, M),
              <<"seasons">> => [#{<<"season">> => maps:get(<<"season_number">>, S), <<"episodes">> => maps:get(<<"episode_count">>, S, 0)}
                                || S <- maps:get(<<"seasons">>, M, []), maps:get(<<"season_number">>, S, 0) > 0]};
        _ ->
            M = req("/movie/" ++ binary_to_list(IdB), [], Lang),
            #{<<"name">> => g(<<"title">>, M), <<"plot">> => g(<<"overview">>, M), <<"poster">> => img(maps:get(<<"poster_path">>, M, null)),
              <<"year">> => year(maps:get(<<"release_date">>, M, null)), <<"rating">> => round1(maps:get(<<"vote_average">>, M, null)),
              <<"genre">> => genres(M), <<"genre_ids">> => genre_ids(M), <<"duration_min">> => maps:get(<<"runtime">>, M, null), <<"tmdb_id">> => maps:get(<<"id">>, M)}
    end.

genre_ids(M) -> [maps:get(<<"id">>, G) || G <- maps:get(<<"genres">>, M, [])].

genres(M) -> iolist_to_binary(lists:join(<<", ">>, [maps:get(<<"name">>, G) || G <- maps:get(<<"genres">>, M, [])])).

round1(null) -> null;
round1(V) when is_number(V) -> round(V * 10) / 10.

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

%% episode titles / plots / runtimes of one season: #{EpisodeNumber => Map}
season(TvId, Season, Lang) ->
    try
        M = req("/tv/" ++ integer_to_list(TvId) ++ "/season/" ++ integer_to_list(Season), [], Lang),
        maps:from_list([{maps:get(<<"episode_number">>, E), #{<<"title">> => g(<<"name">>, E), <<"plot">> => g(<<"overview">>, E),
                                                           <<"duration_min">> => maps:get(<<"runtime">>, E, null)}}
                        || E <- maps:get(<<"episodes">>, M, [])])
    catch _:_ -> #{}
    end.
