-module(np_videos).
-export([list/0, upload/4, delete/1, file/1]).

%% the admin's own status videos (offline, banned, expired, too many connections); the engines fall back to built-in ones
-define(DIR, "/var/lib/nexpanel/videos").
-define(KINDS, [<<"offline">>, <<"banned">>, <<"expired">>, <<"expiring">>, <<"connections">>]).
-define(MAX, 50000000).

path(K) -> filename:join(?DIR, binary_to_list(K) ++ ".ts").

file(K) ->
    case lists:member(K, ?KINDS) andalso filelib:is_regular(path(K)) of
        true -> {ok, path(K)};
        false -> {error, <<"No video">>}
    end.

list() ->
    V = vers(),
    [#{kind => K, custom => filelib:is_regular(path(K)), size => filelib:file_size(path(K)), ver => maps:get(K, V, 0)} || K <- ?KINDS].

vers() ->
    case maps:get(<<"status_video_ver">>, np_db:settings(), #{}) of M when is_map(M) -> M; _ -> #{} end.

%% chunked upload: offset 0 starts a file, each chunk must continue it, the last one publishes it
upload(K, Off, Data, Done) ->
    case lists:member(K, ?KINDS) of
        false -> {error, <<"Unknown video">>};
        true ->
            ok = filelib:ensure_dir(?DIR ++ "/"),
            Tmp = path(K) ++ ".part",
            Size = case Off of 0 -> 0; _ -> filelib:file_size(Tmp) end,
            if
                Off =/= Size -> {error, offset};
                Off + byte_size(Data) > ?MAX -> file:delete(Tmp), {error, <<"The video is larger than 50 MB">>};
                true ->
                    Mode = case Off of 0 -> [write, raw, binary]; _ -> [append, raw, binary] end,
                    ok = file:write_file(Tmp, Data, Mode),
                    case Done of
                        false -> {ok, Off + byte_size(Data)};
                        true -> publish(K, Tmp)
                    end
            end
    end.

publish(K, Tmp) ->
    {ok, F} = file:open(Tmp, [read, raw, binary]),
    Head = case file:read(F, 564) of {ok, H} -> H; _ -> <<>> end,
    file:close(F),
    case Head of
        <<16#47, _:187/binary, 16#47, _:187/binary, 16#47, _/binary>> ->
            ok = file:rename(Tmp, path(K)),
            set_ver(K, erlang:system_time(second)),
            {ok, filelib:file_size(path(K))};
        _ ->
            file:delete(Tmp),
            {error, <<"This is not an MPEG-TS (.ts) video">>}
    end.

delete(K) ->
    case lists:member(K, ?KINDS) of
        false -> {error, <<"Unknown video">>};
        true -> file:delete(path(K)), set_ver(K, 0), ok
    end.

set_ver(K, V) ->
    np_db:q("INSERT INTO settings(key, value) VALUES ('status_video_ver', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            [np_util:enc((vers())#{K => V})]),
    np_cache:ldel(settings),
    np_cache:bump().
