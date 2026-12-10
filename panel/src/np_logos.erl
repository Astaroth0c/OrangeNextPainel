-module(np_logos).
-export([list/0, add/2, delete/1, image/2, resolve/1, sniff/1, local/2, url/2, mark/1, imgs/2, dirs/0, rel/1]).

%% Logo library of the transcode (beta): uploaded once (PNG, JPEG or GIF, 4 MB at most), reused by any channel,
%% served by its SHA-256 to the panel (thumbnails) and to the engines of every server (they check the SHA-256).

-define(MAX, 4194304).

list() ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(json_build_object('id', l.id, 'name', l.name, 'mime', l.mime, 'width', l.width, "
                         "'height', l.height, 'size', octet_length(l.data), 'sha256', l.sha256, 'created_at', l.created_at, "
                         "'used', (SELECT count(*) FROM streams s WHERE s.overlay->>'logo_id' = l.id::text)) ORDER BY l.id DESC), '[]') "
                         "FROM transcode_logos l", []),
    json:decode(J).

add(Name0, B64) when is_binary(B64) ->
    Data = try base64:decode(B64) catch _:_ -> throw(<<"The file could not be read">>) end,
    byte_size(Data) > ?MAX andalso throw(<<"The logo must be 4 MB or less">>),
    {Mime, W, H} = case sniff(Data) of undefined -> throw(<<"The logo must be a PNG, JPEG or GIF image">>); S -> S end,
    (W < 1 orelse H < 1 orelse W * H > 4096 * 4096) andalso throw(<<"The logo picture must be 4096 x 4096 or smaller">>),
    Sha = binary:encode_hex(crypto:hash(sha256, Data), lowercase),
    Name = case string:trim(if is_binary(Name0) -> Name0; true -> <<>> end) of
               <<>> -> <<"logo">>;
               N -> unicode:characters_to_binary(string:slice(N, 0, 120))
           end,
    [Row] = np_db:rows("INSERT INTO transcode_logos(name, mime, data, sha256, width, height) VALUES ($1, $2, $3, $4, $5, $6) "
                       "ON CONFLICT (sha256) DO UPDATE SET name = transcode_logos.name RETURNING id, name, width, height, sha256",
                       [Name, Mime, Data, Sha, W, H]),
    Row;
add(_, _) -> throw(<<"Choose a logo file">>).

%% refused while a channel uses it
delete(Id) ->
    case np_db:rows("SELECT name FROM streams WHERE overlay->>'logo_id' = $1::text ORDER BY name LIMIT 6", [integer_to_binary(Id)]) of
        [] ->
            np_db:q("DELETE FROM transcode_logos WHERE id = $1", [Id]),
            ok;
        Rows ->
            throw(iolist_to_binary(["This logo is used by ", lists:join(<<", ">>, [N || #{<<"name">> := N} <- Rows]),
                                    ": remove it from these channels first"]))
    end.

image(Sha, Req) ->
    Ok = byte_size(Sha) =:= 64 andalso binary:match(Sha, [<<"/">>, <<".">>]) =:= nomatch,
    case Ok andalso np_db:rows("SELECT mime, data FROM transcode_logos WHERE sha256 = $1", [Sha]) of
        [#{<<"mime">> := M, <<"data">> := D}] ->
            cowboy_req:reply(200, #{<<"content-type">> => M, <<"cache-control">> => <<"public, max-age=31536000, immutable">>,
                                    <<"x-content-type-options">> => <<"nosniff">>}, D, Req);
        _ -> np_util:err(Req, 404, <<"Not found">>)
    end.

%% a channel saved with a library logo carries its SHA-256 (an unknown logo is dropped)
resolve(#{<<"logo_id">> := Id} = O) when is_integer(Id), Id > 0 ->
    case np_db:rows("SELECT sha256 FROM transcode_logos WHERE id = $1", [Id]) of
        [#{<<"sha256">> := S}] -> O#{<<"logo_sha">> => S, <<"url">> => <<>>, <<"on">> => true};
        _ -> O#{<<"logo_id">> => 0, <<"logo_sha">> => <<>>}
    end;
resolve(O) -> O.

%% ---------- logos and posters on this server (own files, like XC VM / XUI) ----------
%% A file of the logo folders (Settings > Playlists & API > Logo folders), given by its path, its name, or as XC VM / XUI
%% "s:1:/images/x.png" (its file name, like XC VM's validateURL): apps get <this server>/images/<name>. np_img in the
%% database follows the same rules for the player API (its '@np-img@' mark is replaced here with the request's address)

-define(MARK, <<"@np-img@">>).
-define(LOCAL_MAX, 8388608).

dirs() ->
    [D || P <- re:split(np_util:ss(<<"logo_dirs">>), "[\\n,]", [{return, binary}]),
          D <- [string:trim(string:trim(P), trailing, "/")], is_binary(D), D =/= <<>>, binary:first(D) =:= $/].

%% its name in the logo folders, or undefined (an address, or nothing)
rel(<<>>) -> undefined;
rel(<<"s:", _/binary>> = V) ->
    case re:run(V, "^s:[0-9]+:(?:.*/)?([^/]*)$", [{capture, all_but_first, binary}]) of
        {match, [N]} when N =/= <<>> -> N;
        _ -> undefined
    end;
rel(<<"//", _/binary>>) -> undefined;
rel(<<"/", _/binary>> = V) ->
    case [binary:part(V, byte_size(D) + 1, byte_size(V) - byte_size(D) - 1) || D <- dirs(), byte_size(V) > byte_size(D) + 1,
                                                                             binary:part(V, 0, byte_size(D) + 1) =:= <<D/binary, "/">>] of
        [R | _] -> R;
        [] -> undefined
    end;
rel(V) when is_binary(V) ->
    case re:run(V, "^[a-zA-Z][a-zA-Z0-9+.-]*:", [{capture, none}]) of
        match -> undefined;
        nomatch -> case re:replace(V, "^(\\./)+", "", [{return, binary}]) of <<>> -> undefined; R -> R end
    end;
rel(_) -> undefined.

%% the address apps get for a logo (the panel's own rows: M3U, guide, Enigma2, MAG)
url(Base, V) ->
    case rel(V) of
        undefined -> V;
        R -> iolist_to_binary([Base, "/images/", uri_string:quote(R, "/")])
    end.

%% for answers built before the address is known (MAG): replaced by imgs/2
mark(V) ->
    case rel(V) of
        undefined -> V;
        R -> <<?MARK/binary, R/binary>>
    end.

%% the player API's answers (built in the database, cached) and MAG's: each mark becomes this request's address
imgs(Req, B) when is_binary(B) ->
    case binary:split(B, ?MARK, [global]) of
        [B] -> B;
        [H | T] ->
            Pre = <<(case is_binary(Req) of true -> Req; false -> np_util:public_base(Req) end)/binary, "/images/">>,
            iolist_to_binary([H | [[Pre, case binary:match(P, <<"\"">>) of
                                             {S, _} -> [uri_string:quote(binary:part(P, 0, S), "/"), binary:part(P, S, byte_size(P) - S)];
                                             nomatch -> P
                                         end] || P <- T]])
    end;
imgs(_, B) -> B.

%% GET /images/<name> (apps) or /images/?p=<what the logo field holds> (the panel's thumbnails): an image of the logo
%% folders only (PNG, JPEG, GIF, WebP, 8 MB at most), anything else 404
local(Rest, Req) ->
    Name = case Rest of
               <<>> -> rel(proplists:get_value(<<"p">>, cowboy_req:parse_qs(Req), <<>>));
               _ -> case uri_string:percent_decode(Rest) of B when is_binary(B) -> B; _ -> undefined end
           end,
    case is_binary(Name) andalso file_of(Name) of
        {ok, Mime, Data} ->
            cowboy_req:reply(200, #{<<"content-type">> => Mime, <<"cache-control">> => <<"public, max-age=86400">>,
                                    <<"x-content-type-options">> => <<"nosniff">>, <<"access-control-allow-origin">> => <<"*">>}, Data, Req);
        _ -> cowboy_req:reply(404, #{<<"content-type">> => <<"text/plain">>}, <<"404 Not Found">>, Req)
    end.

file_of(N) ->
    Ext = string:lowercase(filename:extension(N)),
    Safe = N =/= <<>> andalso binary:first(N) =/= $/ andalso binary:match(N, [<<"..">>, <<"\\">>, <<0>>, <<"\"">>]) =:= nomatch
           andalso lists:member(Ext, [<<".png">>, <<".jpg">>, <<".jpeg">>, <<".gif">>, <<".webp">>]),
    Files = case Safe of true -> [F || D <- dirs(), F <- [<<D/binary, "/", N/binary>>], filelib:is_regular(F)]; false -> [] end,
    case Files of
        [F | _] ->
            case filelib:file_size(F) =< ?LOCAL_MAX andalso file:read_file(F) of
                {ok, Data} ->
                    case {sniff(Data), Data} of
                        {{Mime, _, _}, _} -> {ok, Mime, Data};
                        {undefined, <<"RIFF", _:32, "WEBP", _/binary>>} -> {ok, <<"image/webp">>, Data};
                        _ -> none
                    end;
                _ -> none
            end;
        [] -> none
    end.

%% type and size from the first bytes
sniff(<<16#89, "PNG\r\n", 16#1A, "\n", _:32, "IHDR", W:32, H:32, _/binary>>) -> {<<"image/png">>, W, H};
sniff(<<"GIF8", V, "a", W:16/little, H:16/little, _/binary>>) when V =:= $7; V =:= $9 -> {<<"image/gif">>, W, H};
sniff(<<16#FF, 16#D8, Rest/binary>>) -> jpeg(Rest);
sniff(_) -> undefined.

jpeg(<<16#FF, M, _Len:16, _P, H:16, W:16, _/binary>>) when M >= 16#C0, M =< 16#CF, M =/= 16#C4, M =/= 16#C8, M =/= 16#CC ->
    {<<"image/jpeg">>, W, H};
jpeg(<<16#FF, 16#FF, Rest/binary>>) -> jpeg(<<16#FF, Rest/binary>>);
jpeg(<<16#FF, M, Rest/binary>>) when M =:= 16#01; M >= 16#D0, M =< 16#D7 -> jpeg(Rest);
jpeg(<<16#FF, _M, Len:16, Rest/binary>>) when Len >= 2, byte_size(Rest) >= Len - 2 ->
    jpeg(binary:part(Rest, Len - 2, byte_size(Rest) - Len + 2));
jpeg(_) -> undefined.
