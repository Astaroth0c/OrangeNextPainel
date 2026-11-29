-module(np_providers).
-export([check/1, check_all/0, categories/2, items/3, import/4, relink/2, row/1]).

%% Xtream accounts of upstream providers: account check, browse, manual import, link rewrite after credential change.
%% Provider requests go through the local Go engine (/fetch) so the provider proxy / user agent apply.

row(Id) -> np_db:row("SELECT p.*, coalesce(x.url, '') AS proxy_url FROM providers p LEFT JOIN source_proxies x ON x.id = p.proxy_id AND x.enabled WHERE p.id = $1", [Id]).

base(#{<<"url">> := U}) -> string:trim(U, trailing, "/").

api(P, Params) ->
    Q = uri_string:compose_query([{<<"username">>, maps:get(<<"username">>, P)}, {<<"password">>, maps:get(<<"password">>, P)} | Params]),
    Url = <<(base(P))/binary, "/player_api.php?", (iolist_to_binary(Q))/binary>>,
    case np_cluster:node_call(1, "/fetch", #{<<"url">> => Url, <<"proxy">> => maps:get(<<"proxy_url">>, P, <<>>), <<"ua">> => maps:get(<<"user_agent">>, P, <<>>)}, 130000) of
        {200, B} -> try json:decode(B) catch _:_ -> throw(<<"The provider did not answer with Xtream data">>) end;
        {Code, B} when is_integer(Code) ->
            throw(try maps:get(<<"error">>, json:decode(B)) catch _:_ -> <<"Provider error ", (integer_to_binary(Code))/binary>> end);
        {error, _} -> throw(<<"Streaming engine unreachable">>)
    end.

check_all() -> [catch check(Id) || #{<<"id">> := Id} <- np_db:rows("SELECT id FROM providers WHERE enabled", [])], ok.

check(Id) ->
    P = row(Id),
    try api(P, []) of
        #{<<"user_info">> := UI = #{<<"auth">> := A}} when A =:= 1; A =:= <<"1">> ->
            Exp = case maps:get(<<"exp_date">>, UI, null) of null -> null; <<>> -> null; E -> np_util:int(E, 0) end,
            np_db:q("UPDATE providers SET status = $2, max_connections = $3, active_cons = $4, expires_at = CASE WHEN $5::bigint > 0 THEN to_timestamp($5::bigint) END, "
                    "last_check = now() WHERE id = $1",
                    [Id, maps:get(<<"status">>, UI, <<"Active">>), np_util:int(maps:get(<<"max_connections">>, UI, 0), 0),
                     np_util:int(maps:get(<<"active_cons">>, UI, 0), 0), case Exp of null -> 0; _ -> Exp end]),
            {ok, row(Id)};
        _ -> fail(Id, <<"Login refused (wrong username or password)">>)
    catch throw:M -> fail(Id, M)
    end.

fail(Id, M) ->
    np_db:q("UPDATE providers SET status = $2, last_check = now() WHERE id = $1", [Id, <<"Error: ", M/binary>>]),
    {error, M}.

act(<<"live">>) -> {<<"get_live_categories">>, <<"get_live_streams">>, <<"stream_id">>};
act(<<"movie">>) -> {<<"get_vod_categories">>, <<"get_vod_streams">>, <<"stream_id">>};
act(<<"series">>) -> {<<"get_series_categories">>, <<"get_series">>, <<"series_id">>}.

categories(Id, Kind) ->
    {CA, _, _} = act(Kind),
    [#{<<"id">> => np_util:bin(maps:get(<<"category_id">>, C)), <<"name">> => maps:get(<<"category_name">>, C, <<>>)} || C <- list(api(row(Id), [{<<"action">>, CA}]))].

list(L) when is_list(L) -> L;
list(_) -> [].

table(<<"live">>) -> "streams";
table(<<"movie">>) -> "movies";
table(<<"series">>) -> "series".

%% provider items of one category (or all), with "imported" flag
items(Id, Kind, Cat) ->
    {_, SA, Key} = act(Kind),
    Ps = [{<<"action">>, SA}] ++ case Cat of <<>> -> []; undefined -> []; _ -> [{<<"category_id">>, Cat}] end,
    Rs = list(api(row(Id), Ps)),
    Have = sets:from_list([R || #{<<"provider_ref">> := R} <- np_db:rows(["SELECT provider_ref FROM ", table(Kind), " WHERE provider_id = $1"], [Id])], [{version, 2}]),
    [#{<<"id">> => Ref, <<"name">> => maps:get(<<"name">>, R, <<>>), <<"icon">> => icon(R), <<"category_id">> => np_util:bin(maps:get(<<"category_id">>, R, <<>>)),
       <<"epg_channel_id">> => nb(maps:get(<<"epg_channel_id">>, R, <<>>)), <<"container">> => nb(maps:get(<<"container_extension">>, R, <<>>)),
       <<"imported">> => sets:is_element(Ref, Have)}
     || R <- Rs, Ref <- [np_util:bin(maps:get(Key, R, <<>>))]].

nb(null) -> <<>>;
nb(V) -> np_util:bin(V).

icon(R) -> nb(maps:get(<<"stream_icon">>, R, maps:get(<<"cover">>, R, <<>>))).

%% Opts: category_id (or 0 = provider category names), bouquet_ids, server_ids, always_on
import(Id, Kind, Refs0, Opts) ->
    P = row(Id),
    Refs = sets:from_list([np_util:bin(R) || R <- Refs0], [{version, 2}]),
    {CA, SA, Key} = act(Kind),
    Rs = [R || R <- list(api(P, [{<<"action">>, SA}])), sets:is_element(np_util:bin(maps:get(Key, R, <<>>)), Refs)],
    Have = sets:from_list([R || #{<<"provider_ref">> := R} <- np_db:rows(["SELECT provider_ref FROM ", table(Kind), " WHERE provider_id = $1"], [Id])], [{version, 2}]),
    Todo = [R || R <- Rs, not sets:is_element(np_util:bin(maps:get(Key, R)), Have)],
    Fixed = np_util:int(maps:get(<<"category_id">>, Opts, 0), 0),
    CatMap = case Fixed of
                 0 -> maps:from_list([{np_util:bin(maps:get(<<"category_id">>, C)), maps:get(<<"category_name">>, C, <<>>)} || C <- list(api(P, [{<<"action">>, CA}]))]);
                 _ -> #{}
             end,
    CatId = fun(R) ->
        case Fixed of
            0 -> local_cat(Kind, maps:get(np_util:bin(maps:get(<<"category_id">>, R, <<>>)), CatMap, null));
            _ -> Fixed
        end
    end,
    Bqs = [np_util:int(B) || B <- maps:get(<<"bouquet_ids">>, Opts, [])],
    Ids = [I || R <- Todo, I <- [catch insert(Kind, P, R, CatId(R), Opts)], is_integer(I)],
    Col = case Kind of <<"live">> -> <<"live_ids">>; <<"movie">> -> <<"movie_ids">>; <<"series">> -> <<"series_ids">> end,
    _ = Bqs =/= [] andalso Ids =/= [] andalso
        np_db:q(["UPDATE bouquets SET ", Col, " = (SELECT array_agg(DISTINCT x) FROM unnest(", Col, " || $1::bigint[]) x) WHERE id = ANY($2::bigint[])"], [Ids, Bqs]) =/= x,
    case Kind of
        <<"live">> -> [np_admin:stream_reload(I) || I <- Ids], np_epgmatch:match_streams(Ids);
        _ -> ok
    end,
    np_cache:bump(),
    #{<<"added">> => length(Ids), <<"skipped">> => sets:size(Refs) - length(Ids)}.

local_cat(_, null) -> null;
local_cat(Kind, Name) ->
    case np_db:val("SELECT id FROM categories WHERE kind = $1 AND lower(name) = lower($2) ORDER BY id LIMIT 1", [Kind, Name]) of
        I when is_integer(I) -> I;
        _ -> {ok, 1, _, [{I}]} = np_db:q("INSERT INTO categories(kind, name) VALUES ($1, $2) RETURNING id", [Kind, Name]), I
    end.

auth(P) -> <<(maps:get(<<"username">>, P))/binary, "/", (maps:get(<<"password">>, P))/binary, "/">>.

insert(<<"live">>, P, R, Cat, Opts) ->
    Ref = np_util:bin(maps:get(<<"stream_id">>, R)),
    Url = <<(base(P))/binary, "/live/", (auth(P))/binary, Ref/binary, ".", (maps:get(<<"output">>, P))/binary>>,
    Srv = case maps:get(<<"server_ids">>, Opts, []) of [] -> [1]; S -> [np_util:int(X) || X <- S] end,
    {ok, 1, _, [{Id}]} = np_db:q(
        "INSERT INTO streams(name, category_id, sources, proxy_id, user_agent, epg_channel_id, logo, provider_id, provider_ref, server_ids, always_on) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
        [maps:get(<<"name">>, R, Ref), Cat, [Url], maps:get(<<"proxy_id">>, P), maps:get(<<"user_agent">>, P), nb(maps:get(<<"epg_channel_id">>, R, <<>>)),
         icon(R), maps:get(<<"id">>, P), Ref, Srv, maps:get(<<"always_on">>, Opts, true) =/= false]),
    Id;
insert(<<"movie">>, P, R, Cat, _Opts) ->
    Ref = np_util:bin(maps:get(<<"stream_id">>, R)),
    Ext = case nb(maps:get(<<"container_extension">>, R, <<>>)) of <<>> -> <<"mp4">>; E -> E end,
    Url = <<(base(P))/binary, "/movie/", (auth(P))/binary, Ref/binary, ".", Ext/binary>>,
    {ok, 1, _, [{Id}]} = np_db:q(
        "INSERT INTO movies(name, category_id, source, container, proxy_id, user_agent, poster, rating, year, tmdb_id, provider_id, provider_ref) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id",
        [maps:get(<<"name">>, R, Ref), Cat, Url, Ext, maps:get(<<"proxy_id">>, P), maps:get(<<"user_agent">>, P), icon(R),
         num(maps:get(<<"rating">>, R, null)), year(R), int_or_null(maps:get(<<"tmdb">>, R, null)), maps:get(<<"id">>, P), Ref]),
    Id;
insert(<<"series">>, P, R, Cat, _Opts) ->
    Ref = np_util:bin(maps:get(<<"series_id">>, R)),
    Info = api(P, [{<<"action">>, <<"get_series_info">>}, {<<"series_id">>, Ref}]),
    I = case maps:get(<<"info">>, Info, #{}) of M when is_map(M) -> M; _ -> #{} end,
    {ok, 1, _, [{Id}]} = np_db:q(
        "INSERT INTO series(name, category_id, poster, plot, year, rating, genre, provider_id, provider_ref) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
        [maps:get(<<"name">>, R, Ref), Cat, icon(R), nb(maps:get(<<"plot">>, I, maps:get(<<"plot">>, R, <<>>))), year(R),
         num(maps:get(<<"rating">>, R, null)), nb(maps:get(<<"genre">>, R, <<>>)), maps:get(<<"id">>, P), Ref]),
    Eps = case maps:get(<<"episodes">>, Info, #{}) of E when is_map(E) -> lists:append(maps:values(E)); E when is_list(E) -> lists:append(E); _ -> [] end,
    [catch episode(P, Id, E) || E <- Eps, is_map(E)],
    Id.

episode(P, Sid, E) ->
    Ref = np_util:bin(maps:get(<<"id">>, E)),
    Ext = case nb(maps:get(<<"container_extension">>, E, <<>>)) of <<>> -> <<"mp4">>; X -> X end,
    I = case maps:get(<<"info">>, E, #{}) of M when is_map(M) -> M; _ -> #{} end,
    Dur = case np_util:int(maps:get(<<"duration_secs">>, I, 0), 0) of 0 -> null; S -> S div 60 end,
    np_db:q("INSERT INTO episodes(series_id, season, episode, title, source, container, proxy_id, plot, duration_min) "
            "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING",
            [Sid, np_util:int(maps:get(<<"season">>, E, 1), 1), np_util:int(maps:get(<<"episode_num">>, E, 1), 1), nb(maps:get(<<"title">>, E, <<>>)),
             <<(base(P))/binary, "/series/", (auth(P))/binary, Ref/binary, ".", Ext/binary>>, Ext, maps:get(<<"proxy_id">>, P), nb(maps:get(<<"plot">>, I, <<>>)), Dur]).

num(null) -> null;
num(<<>>) -> null;
num(V) when is_number(V) -> V;
num(V) -> try binary_to_float(V) catch _:_ -> try float(binary_to_integer(V)) catch _:_ -> null end end.

int_or_null(V) -> case np_util:int(V, 0) of 0 -> null; I -> I end.

year(R) ->
    Y = np_util:int(maps:get(<<"year">>, R, 0), 0),
    case Y > 1900 of
        true -> Y;
        false ->
            D = nb(maps:get(<<"releaseDate">>, R, maps:get(<<"release_date">>, R, <<>>))),
            case re:run(<<D/binary, " ", (nb(maps:get(<<"name">>, R, <<>>)))/binary>>, "((?:19|20)\\d{2})", [{capture, all_but_first, binary}]) of
                {match, [X]} -> binary_to_integer(X);
                _ -> null
            end
    end.

%% credentials or URL changed: rewrite the sources of everything imported from this provider
relink(Old, New) ->
    case {base(Old), auth(Old)} =:= {base(New), auth(New)} of
        true -> ok;
        false ->
            Id = maps:get(<<"id">>, New),
            [begin
                 O = <<(base(Old))/binary, "/", K/binary, "/", (auth(Old))/binary>>,
                 N = <<(base(New))/binary, "/", K/binary, "/", (auth(New))/binary>>,
                 case K of
                     <<"live">> -> np_db:q("UPDATE streams SET sources = ARRAY(SELECT replace(x, $2, $3) FROM unnest(sources) x) WHERE provider_id = $1", [Id, O, N]);
                     <<"movie">> -> np_db:q("UPDATE movies SET source = replace(source, $2, $3) WHERE provider_id = $1", [Id, O, N]);
                     <<"series">> -> np_db:q("UPDATE episodes SET source = replace(source, $2, $3) WHERE series_id IN (SELECT id FROM series WHERE provider_id = $1)", [Id, O, N])
                 end
             end || K <- [<<"live">>, <<"movie">>, <<"series">>]],
            np_util:ctrl("/control", #{<<"action">> => <<"reload_all">>, <<"id">> => 0}),
            np_cluster:broadcast("/control", #{<<"action">> => <<"reload_all">>, <<"id">> => 0}),
            np_cache:bump(),
            ok
    end.
