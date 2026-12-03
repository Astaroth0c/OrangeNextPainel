-module(np_xaapi).
-export([handle/1]).

%% XAccel-compatible API (/xaapi/stream/...), as on XC VM: scripts written for XAccel drive NexPanel channels.
%% /etc/nexpanel/xaapi.json: {"token", "ips": [..], "write_enabled", "apply_wait_ms"}; /etc/nexpanel/xaapi_slots.json: XAccel slot ->
%% {"xc_id": channel id} (XC VM ids are NexPanel ids after the import)
-define(CONF, "/etc/nexpanel/xaapi.json").
-define(SLOTS, "/etc/nexpanel/xaapi_slots.json").
-define(ACTS, [<<"stats">>, <<"config">>, <<"update">>, <<"start">>, <<"stop">>, <<"restart">>, <<"dynamic-url">>]).

out(Req, Code, M) -> np_xcapi:out(Req, Code, M).

handle(Req) ->
    C = np_xcapi:conf(?CONF),
    Ips = maps:get(<<"ips">>, C, []),
    Tok = maps:get(<<"token">>, C, <<>>),
    case is_list(Ips) andalso lists:member(np_util:ip(Req), Ips) andalso is_binary(Tok) andalso Tok =/= <<>> of
        false -> out(Req, 403, #{<<"error">> => <<"forbidden ip">>});
        true ->
            case re:run(cowboy_req:header(<<"authorization">>, Req, <<>>), "^Token\\s+(\\S+)$", [{capture, [1], binary}]) of
                {match, [T]} when byte_size(T) =:= byte_size(Tok) ->
                    case crypto:hash_equals(T, Tok) of
                        true -> route(Req, C);
                        false -> out(Req, 401, #{<<"error">> => <<"invalid API request">>})
                    end;
                _ -> out(Req, 401, #{<<"error">> => <<"invalid API request">>})
            end
    end.

%% slot -> channel id
slots() ->
    maps:fold(fun(K, V, A) ->
                  case {np_util:int(K, -1), V} of
                      {S, #{<<"xc_id">> := I}} when S >= 0, is_integer(I), I > 0 -> A#{S => I};
                      _ -> A
                  end
              end, #{}, np_xcapi:conf(?SLOTS)).

route(Req, C) ->
    <<"/xaapi", Rest/binary>> = cowboy_req:path(Req),
    Path = iolist_to_binary(string:trim(Rest, both, "/")),
    Slots = slots(),
    case {cowboy_req:method(Req), binary:split(Path, <<"/">>, [global])} of
        {<<"GET">>, [<<"stream">>, <<"stats">>]} -> out(Req, 200, rows(lists:usort(maps:values(Slots)), Slots));
        {M, [<<"stream">>, S, Act]} ->
            case {re:run(S, "^[0-9]+$") =/= nomatch, lists:member(Act, ?ACTS)} of
                {true, true} ->
                    Slot = binary_to_integer(S),
                    case maps:get(Slot, Slots, undefined) of
                        undefined -> out(Req, 404, #{<<"error">> => <<"slot not mapped">>, <<"id">> => Slot});
                        Id -> slot(Req, C, M, Act, Slot, Id, Slots)
                    end;
                _ -> out(Req, 404, #{<<"error">> => <<"invalid API request">>, <<"path">> => Path})
            end;
        _ -> out(Req, 404, #{<<"error">> => <<"invalid API request">>, <<"path">> => Path})
    end.

slot(Req, _, _, Act, Slot, Id, Slots) when Act =:= <<"stats">>; Act =:= <<"config">> ->
    case rows([Id], Slots) of
        [] -> out(Req, 404, #{<<"error">> => <<"stream not found">>, <<"id">> => Slot});
        [R | _] when Act =:= <<"stats">> -> out(Req, 200, R#{<<"id">> => Slot});
        [R | _] -> out(Req, 200, (maps:with([<<"name">>, <<"input_urls">>, <<"status">>], R))#{<<"id">> => Slot, <<"xc_id">> => Id})
    end;
slot(Req, _, M, _, _, _, _) when M =/= <<"POST">> -> out(Req, 405, #{<<"error">> => <<"POST required">>});
slot(Req, C, _, <<"dynamic-url">>, Slot, Id, Slots) ->
    {B, Req2} = np_util:body(Req),
    case maps:get(<<"_">>, B, undefined) of
        [_ | _] = Urls ->
            Cur = rows([Id], Slots),
            Placeholder = [1 || #{<<"url">> := U} <- Cur, is_binary(U), binary:match(U, <<"127.0.0.1:8899">>) =/= nomatch] =/= [],
            Healthy = [1 || #{<<"status">> := <<"running">>, <<"bitrate">> := K} <- Cur, K > 0] =/= [] andalso not Placeholder,
            Force = case lists:keyfind(<<"force">>, 1, cowboy_req:parse_qs(Req2)) of
                        {_, F} -> F =/= true andalso F =/= <<>> andalso F =/= <<"0">>;
                        false -> false
                    end,
            case Healthy andalso not Force of
                true ->
                    log(Req2, io_lib:format("REFUS dynamic-url slot=~b id=~b : channel playing", [Slot, Id])),
                    [#{<<"status">> := St} | _] = Cur,
                    out(Req2, 409, #{<<"ok">> => false, <<"error">> => <<"stream is online, not restarted (use ?force=1)">>, <<"id">> => Slot,
                                     <<"xc_id">> => Id, <<"status">> => St});
                false -> update(Req2, C, Slot, Id, Slots, #{<<"input_urls">> => [np_util:bin(U) || U <- Urls]}, true)
            end;
        _ -> out(Req2, 400, #{<<"ok">> => false, <<"error">> => <<"json list of urls required">>})
    end;
slot(Req, C, _, <<"update">>, Slot, Id, Slots) ->
    {B, Req2} = np_util:body(Req),
    update(Req2, C, Slot, Id, Slots, B, false);
slot(Req, C, _, Act, Slot, Id, _) ->
    W = writes(C),
    log(Req, io_lib:format("~s slot=~b id=~b", [case W of true -> string:uppercase(Act); false -> <<"DRY ", Act/binary>> end, Slot, Id])),
    case W of
        false -> out(Req, 200, #{<<"ok">> => true, <<"dry_run">> => true, <<"id">> => Slot, <<"xc_id">> => Id, <<"action">> => Act});
        true -> out(Req, 200, #{<<"ok">> => true, <<"id">> => Slot, <<"xc_id">> => Id, <<"action">> => Act, <<"result">> => #{Act => control(Act, Id)}})
    end.

writes(C) -> maps:get(<<"write_enabled">>, C, false) =:= true.

update(Req, C, Slot, Id, Slots, B, Restart) ->
    %% XAccel carries the ClearKey in the address (?decryption_key=KID:KEY): NexPanel keeps it in drm_keys, like the XC VM import
    {Urls, Keys} = case maps:get(<<"input_urls">>, B, undefined) of
                       L when is_list(L) ->
                           lists:foldr(fun(U, {Us, Ks}) -> {Cl, K} = np_import:strip_drm(np_util:bin(U)), {[local(Cl, Id, Slots) | Us], K ++ Ks} end,
                                       {[], []}, L);
                       _ -> {undefined, []}
                   end,
    Name = case maps:get(<<"name">>, B, undefined) of N when is_binary(N), N =/= <<>> -> N; _ -> undefined end,
    W = writes(C),
    Shown = maps:filter(fun(_, V) -> V =/= undefined end, #{<<"input_urls">> => Urls, <<"name">> => Name}),
    log(Req, io_lib:format("~s slot=~b id=~b ~s keys=~b", [case W of true -> "UPDATE"; false -> "DRY update" end, Slot, Id, np_util:enc(Shown), length(Keys)])),
    ModRef = is_list(Urls) andalso lists:any(fun np_lines:module_ref/1, Urls),
    case {map_size(Shown), W} of
        _ when ModRef -> out(Req, 200, #{<<"ok">> => false, <<"error">> => <<"a module cannot be set as source through this API">>});
        {0, _} -> out(Req, 200, #{<<"ok">> => false, <<"error">> => <<"nothing to update">>});
        {_, false} -> out(Req, 200, #{<<"ok">> => true, <<"dry_run">> => true, <<"id">> => Slot, <<"xc_id">> => Id});
        {_, true} ->
            %% new addresses = new keys (none when the address has none: placeholder, relay, plain source)
            np_db:q("UPDATE streams SET sources = coalesce($2, sources), name = coalesce($3, name), "
                    "drm_keys = CASE WHEN $2::text[] IS NULL THEN drm_keys ELSE $4 END WHERE id = $1",
                    [Id, case Urls of undefined -> null; _ -> Urls end, case Name of undefined -> null; _ -> Name end,
                     iolist_to_binary(lists:join(<<"\n">>, lists:usort(Keys)))]),
            np_cache:bump(),
            %% like an edit from another screen: the channel restarts only when its sources changed
            np_admin:stream_reload(Id),
            timer:sleep(np_util:int(maps:get(<<"apply_wait_ms">>, C, 2500), 2500)),
            case Restart of
                true ->
                    S1 = control(<<"stop">>, Id),
                    timer:sleep(1000),
                    out(Req, 200, #{<<"ok">> => true, <<"id">> => Slot, <<"xc_id">> => Id, <<"action">> => <<"dynamic-url">>,
                                    <<"result">> => #{<<"stop">> => S1, <<"start">> => control(<<"start">>, Id)}});
                false -> out(Req, 200, #{<<"ok">> => true, <<"id">> => Slot, <<"xc_id">> => Id, <<"updated">> => maps:keys(Shown)})
            end
    end.

%% XAccel's local copy of another slot (http://127.0.0.1/stream/<slot>/channel.ts?...): that channel's signed relay on the server
%% playing this one
local(U, Id, Slots) ->
    case re:run(U, "^https?://(127\\.0\\.0\\.1|localhost)(:[0-9]+)?/stream/([0-9]+)/channel\\.ts", [{capture, [3], binary}]) of
        {match, [S]} ->
            case maps:get(binary_to_integer(S), Slots, undefined) of
                undefined -> U;
                Target ->
                    Srv = server(Id),
                    case [X || #{<<"id">> := I} = X <- np_cluster:servers(), I =:= Srv] of
                        [Sv | _] ->
                            Key = case Srv of 1 -> list_to_binary(np_util:env("NP_INTERNAL_KEY")); _ -> maps:get(<<"api_key">>, Sv) end,
                            Tok = binary:encode_hex(crypto:mac(hmac, sha256, Key, io_lib:format("relay:~b:0", [Target])), lowercase),
                            iolist_to_binary(io_lib:format("http://127.0.0.1:~b/relay/~b/0/~s.ts", [np_util:int(maps:get(<<"http_port">>, Sv, 80), 80), Target, Tok]));
                        [] -> U
                    end
            end;
        nomatch -> U
    end.

server(Id) ->
    case np_db:val("SELECT coalesce((SELECT min(s) FROM unnest(server_ids) s), 1) FROM streams WHERE id = $1", [Id]) of
        I when is_integer(I) -> I;
        _ -> 1
    end.

control(Act, Id) ->
    np_db:q(case Act of
                <<"stop">> -> "UPDATE streams SET stopped = always_on WHERE id = $1";
                <<"start">> -> "UPDATE streams SET enabled = true, stopped = false WHERE id = $1";
                _ -> "UPDATE streams SET stopped = false WHERE id = $1"
            end, [Id]),
    R = np_admin:ctrl_all("/control", #{<<"action">> => Act, <<"id">> => Id}),
    np_cache:bump(),
    element(1, R) =:= ok.

%% XAccel's stream rows (id = slot), state of the channel on its first server
rows([], _) -> [];
rows(Ids, Slots) ->
    Rev = maps:fold(fun(S, I, A) -> A#{I => S} end, #{}, Slots),
    [row(R, Rev) || R <- np_db:rows("SELECT id, name, sources, coalesce((SELECT min(s) FROM unnest(server_ids) s), 1) AS srv FROM streams "
                                    "WHERE id = ANY($1::bigint[]) ORDER BY id", [Ids])].

row(#{<<"id">> := Id, <<"name">> := Name, <<"sources">> := Src, <<"srv">> := Srv}, Rev) ->
    {V, Known} = stat(Srv, integer_to_binary(Id)),
    St = case maps:get(<<"status">>, V, <<>>) of
             <<"online">> -> <<"running">>;
             <<"connecting">> -> <<"starting">>;
             <<"down">> -> <<"restarting">>;
             %% no fresh heartbeat from that server: unknown, never "stopped" (scripts re-apply = restart games in progress)
             _ when not Known -> <<"starting">>;
             _ -> <<"stopped">>
         end,
    Live = St =:= <<"running">> orelse St =:= <<"starting">>,
    Up = case Live of true -> max(0, np_util:int(maps:get(<<"uptime">>, V, 0))); false -> 0 end,
    Srcs = case Src of L when is_list(L) -> L; _ -> [] end,
    #{<<"id">> => maps:get(Id, Rev, Id), <<"xc_id">> => Id, <<"name">> => Name, <<"status">> => St,
      <<"bitrate">> => case Live of true -> round(num(maps:get(<<"bps">>, V, 0)) / 1000); false -> 0 end, <<"uptime">> => Up,
      <<"input_urls">> => Srcs, <<"url">> => case Srcs of [U | _] -> U; [] -> null end, <<"server_id">> => Srv, <<"time">> => Up,
      <<"speed">> => null, <<"pid">> => case Live of true -> 1; false -> 0 end, <<"xc_status">> => case St of <<"restarting">> -> 1; _ -> 0 end}.

num(N) when is_number(N) -> N;
num(_) -> 0.

%% {channel stats, whether that server's stats are known}
stat(1, Sid) -> {np_xcapi:node_stat(1, Sid), true};
stat(Srv, Sid) ->
    case np_cluster:node_stats(Srv) of
        #{<<"streams">> := M} when is_map(M) -> {maps:get(Sid, M, #{}), true};
        _ -> {#{}, false}
    end.

%% journal of the writes (sources carry keys / passwords: hidden)
log(Req, S) ->
    L = re:replace(iolist_to_binary(S), "(decryption_key|password)=[^&\\s\"]+", "\\1=***", [global, {return, binary}]),
    logger:notice("xaapi ~s ~s", [np_util:ip(Req), L]).
