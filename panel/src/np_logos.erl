-module(np_logos).
-export([list/0, add/2, delete/1, image/2, resolve/1, sniff/1]).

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
