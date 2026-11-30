-module(np_rsdetect).
-export([seen/4, blocked/3, probe/1, ua_sig/1]).

%% Hidden restreamers, like XC VM "detect restream": a normal (not restreamer) line watched from an IP that runs
%% a streaming server. Each IP is probed once a day in the background; the answer is kept in Valkey.

-define(DAY, 86400).
-define(SIGS, [{<<"\"user_info\"">>, <<"an IPTV panel (Xtream API)">>}, {<<"\"server_info\"">>, <<"an IPTV panel (Xtream API)">>},
               {<<"xtream">>, <<"an Xtream panel">>}, {<<"xui.one">>, <<"a XUI panel">>}, {<<"xc_vm">>, <<"an XC VM panel">>},
               {<<"nexpanel">>, <<"a NexPanel server">>}, {<<"flussonic">>, <<"a Flussonic server">>}, {<<"nimble">>, <<"a Nimble Streamer server">>},
               {<<"wowza">>, <<"a Wowza server">>}, {<<"tvheadend">>, <<"a Tvheadend server">>}, {<<"stalker">>, <<"a Stalker portal">>}]).

key(Ip) -> <<"np:rsd:", Ip/binary>>.

watched(L) -> np_util:sb(<<"detect_restream">>) andalso maps:get(<<"is_restreamer">>, L, false) =/= true.

%% what runs at this IP, false when nothing (or not probed yet)
found(Ip) ->
    case np_kv:q(["GET", key(Ip)]) of
        V when is_binary(V), V =/= <<"-">>, V =/= <<"?">> -> V;
        _ -> false
    end.

%% panels that restream with their own user agent (XC VM detect)
-define(UAS, [{<<"xc_vm">>, <<"an XC VM panel (its user agent)">>}, {<<"xc-vm">>, <<"an XC VM panel (its user agent)">>},
              {<<"xtream">>, <<"an Xtream panel (its user agent)">>}, {<<"xui.one">>, <<"a XUI panel (its user agent)">>},
              {<<"xuione">>, <<"a XUI panel (its user agent)">>}, {<<"nexpanel">>, <<"a NexPanel server (its user agent)">>}]).

ua_sig(Ua) when is_binary(Ua), Ua =/= <<>> ->
    U = string:lowercase(Ua),
    case [W || {S, W} <- ?UAS, binary:match(U, S) =/= nomatch] of [W | _] -> W; [] -> false end;
ua_sig(_) -> false.

%% refuse the connection: a known restream server and "Refuse hidden restreamers" is on
blocked(L, Ip, Ua) when is_binary(Ip), Ip =/= <<>> ->
    watched(L) andalso np_util:sb(<<"restream_deny">>) andalso (found(Ip) =/= false orelse ua_sig(Ua) =/= false);
blocked(_, _, _) -> false.

%% a normal line opened a connection: a panel user agent is caught at once, otherwise its IP is probed once a day
seen(L, Ip, Cid, Ua) when is_binary(Ip), Ip =/= <<>> ->
    case watched(L) andalso not np_util:ip_in(Ip, np_util:ss(<<"flood_ips_exclude">>)) of
        false -> ok;
        true when Ua =/= <<>> ->
            case ua_sig(Ua) of
                false -> seen2(L, Ip, Cid);
                W -> np_kv:q(["SET", key(Ip), W, "EX", ?DAY]), act(L, Ip, Cid, W)
            end;
        true -> seen2(L, Ip, Cid)
    end;
seen(_, _, _, _) -> ok.

seen2(L, Ip, Cid) ->
    case np_kv:q(["SET", key(Ip), "?", "NX", "EX", 120]) of
        <<"OK">> -> spawn(fun() -> catch check(L, Ip, Cid) end), ok;
        _ -> case found(Ip) of false -> ok; What -> act(L, Ip, Cid, What) end
    end.

check(L, Ip, Cid) ->
    What = probe(Ip),
    np_kv:q(["SET", key(Ip), case What of false -> <<"-">>; W -> W end, "EX", ?DAY]),
    _ = What =/= false andalso act(L, Ip, Cid, What),
    ok.

act(L, Ip, Cid, What) ->
    Lid = maps:get(<<"id">>, L),
    Deny = np_util:sb(<<"restream_deny">>),
    _ = Deny andalso np_lines:kill(Cid),
    case np_kv:q(["SET", <<"np:rsda:", (integer_to_binary(Lid))/binary, ":", Ip/binary>>, "1", "NX", "EX", ?DAY]) of
        <<"OK">> ->
            Off = np_util:sb(<<"detect_restream_disable_line">>),
            Ban = np_util:sb(<<"detect_restream_block_ip">>),
            Done = [<<"connection refused">> || Deny] ++ [<<"line disabled">> || Off] ++ [<<"IP blocked">> || Ban],
            Reason = iolist_to_binary([<<"Hidden restreamer: ">>, Ip, <<" runs ">>, What,
                                       case Done of [] -> <<>>; _ -> [<<" (">>, lists:join(<<", ">>, Done), <<")">>] end]),
            np_db:q("INSERT INTO resale_alerts(line_id, username, owner_id, reason, ips) SELECT id, username, owner_id, $2, ARRAY[$3::text] FROM lines WHERE id = $1",
                    [Lid, Reason, Ip]),
            _ = Off andalso begin np_db:q("UPDATE lines SET enabled = false WHERE id = $1", [Lid]), np_lines:kill_line(Lid) end,
            _ = Ban andalso np_blocks:add(<<"ip">>, Ip, <<"Hidden restreamer (line ", (maps:get(<<"username">>, L, integer_to_binary(Lid)))/binary, ")">>),
            ok;
        _ -> ok
    end.

%% asks each port for the Xtream API and looks for a streaming server in the answer
probe(Ip) ->
    case inet:parse_address(binary_to_list(Ip)) of
        {ok, A} ->
            Self = self(),
            Ref = make_ref(),
            Ports = ports(),
            [spawn(fun() -> Self ! {Ref, catch http(A, Ip, P)} end) || P <- Ports],
            collect(Ref, length(Ports), erlang:monotonic_time(millisecond) + 5000);
        _ -> false
    end.

ports() ->
    Ps = [np_util:int(X, 0) || X <- binary:split(np_util:ss(<<"detect_restream_ports">>), [<<",">>, <<" ">>, <<";">>, <<"\n">>], [global, trim_all])],
    lists:sublist(lists:usort([P || P <- Ps, P > 0, P < 65536]), 12).

collect(_, 0, _) -> false;
collect(Ref, N, End) ->
    receive
        {Ref, W} when is_binary(W) -> W;
        {Ref, _} -> collect(Ref, N - 1, End)
    after max(0, End - erlang:monotonic_time(millisecond)) -> false
    end.

http(A, Ip, Port) ->
    {ok, S} = gen_tcp:connect(A, Port, [binary, {active, false}, {packet, raw}], 1500),
    Host = case tuple_size(A) of 8 -> [$[, Ip, $]]; _ -> Ip end,
    ok = gen_tcp:send(S, ["GET /player_api.php HTTP/1.0\r\nHost: ", Host, ":", integer_to_list(Port),
                          "\r\nUser-Agent: Mozilla/5.0\r\nConnection: close\r\n\r\n"]),
    B = recv(S, <<>>, erlang:monotonic_time(millisecond) + 2500),
    gen_tcp:close(S),
    sig(list_to_binary(string:to_lower(binary_to_list(B))), ?SIGS).

recv(_, Acc, _) when byte_size(Acc) >= 16384 -> Acc;
recv(S, Acc, End) ->
    case gen_tcp:recv(S, 0, max(1, End - erlang:monotonic_time(millisecond))) of
        {ok, D} -> recv(S, <<Acc/binary, D/binary>>, End);
        _ -> Acc
    end.

sig(B, [{K, W} | T]) -> case binary:match(B, K) of nomatch -> sig(B, T); _ -> W end;
sig(_, []) -> false.
