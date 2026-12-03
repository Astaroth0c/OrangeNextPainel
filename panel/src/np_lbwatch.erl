-module(np_lbwatch).
-behaviour(gen_server).
-export([start_link/0, healthy/1, state/1, link_down/1, link_up/1, relay_ok/1, relay_state/1]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

%% Load balancers and proxies the main may send viewers to, like XC VM's "server online" but without its delay: a server is out of
%% rotation as soon as its engine's link to the panel drops (closed, or no answer to the panel's pings) or when its viewer port
%% stops answering the main (2 checks in a row, one every 2 s), and back in as soon as it answers again.
-define(T, np_health).
-define(TICK, 2000).
-define(FAILS, 2).

start_link() -> gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

healthy(1) -> true;
healthy(I) -> try not (ets:member(?T, {I, link}) orelse ets:member(?T, {I, port})) catch _:_ -> true end.

%% Servers page: why a server gets no new viewers
state(I) ->
    try {ets:member(?T, {I, port}), ets:member(?T, {I, link})} of
        {true, _} -> <<"unreachable">>;
        {_, true} -> <<"link_down">>;
        _ -> <<"ok">>
    catch _:_ -> <<"ok">>
    end.

%% HTTP(S) relays of the anti-block regions: /np-r/ping through the relay must reach its server (every 30 s, 2 misses = out)
relay_ok(I) -> try not ets:member(?T, {relay, I}) catch _:_ -> true end.

%% Proxies > Regions: true (answers), false (out), null (not checked yet)
relay_state(I) ->
    case relay_ok(I) of
        false -> false;
        true -> case catch ets:member(?T, {relay_up, I}) of true -> true; _ -> null end
    end.

link_down(I) -> gen_server:cast(?MODULE, {link, I, down}).
link_up(I) -> gen_server:cast(?MODULE, {link, I, up}).

init([]) ->
    ets:new(?T, [named_table, protected, set, {read_concurrency, true}]),
    self() ! tick,
    {ok, #{fails => #{}, seen => #{}, n => 0, rfails => #{}}}.

handle_call(_, _, S) -> {reply, ok, S}.

handle_cast({link, I, down}, S) ->
    out(I, link, "engine link lost"),
    {noreply, S};
handle_cast({link, I, up}, S) ->
    ets:take(?T, {I, link}) =/= [] andalso logger:info("server ~p: engine link back", [I]),
    {noreply, S};
handle_cast(_, S) -> {noreply, S}.

handle_info(tick, S0 = #{fails := F, seen := Seen, n := Tn}) ->
    erlang:send_after(?TICK, self(), tick),
    S = S0#{n := Tn + 1},
    Tn rem 15 =:= 0 andalso relays(),
    Me = self(),
    Ts = targets(),
    Ids = [I || {I, _, _} <- Ts],
    [spawn(fun() -> Me ! {probe, I, P, probe(Ip, P)} end) || {I, Ip, P} <- Ts],
    %% removed or disabled servers: nothing kept about their port
    [ets:delete(?T, K) || {K = {I, port}, _} <- ets:tab2list(?T), not lists:member(I, Ids)],
    {noreply, S#{fails := maps:with(Ids, F), seen := maps:with([{I, P} || {I, _, P} <- Ts], Seen)}};
handle_info({probe, I, P, true}, S = #{fails := F, seen := Seen}) ->
    maps:get({I, P}, Seen, false) orelse np_kv:q(["SET", key(I, P), "1", "EX", 2592000]),
    ets:take(?T, {I, port}) =/= [] andalso logger:info("server ~p: viewer port answers again, back in rotation", [I]),
    {noreply, S#{fails := F#{I => 0}, seen := Seen#{{I, P} => true}}};
handle_info({probe, I, P, false}, S = #{fails := F, seen := Seen0}) ->
    K = {I, P},
    Seen = case maps:is_key(K, Seen0) of true -> Seen0; false -> Seen0#{K => np_kv:q(["EXISTS", key(I, P)]) =:= <<"1">>} end,
    N = maps:get(I, F, 0) + 1,
    %% a port the main never reached (firewalled for it, or just changed in Edit server) is not a failure
    case maps:get(K, Seen) of
        true when N >= ?FAILS -> out(I, port, "viewer port does not answer");
        true -> ok;
        false -> ets:delete(?T, {I, port})
    end,
    {noreply, S#{fails := F#{I => N}, seen := Seen}};
handle_info({relay, I, true}, S = #{rfails := F}) ->
    ets:take(?T, {relay, I}) =/= [] andalso logger:info("relay ~p answers again", [I]),
    ets:insert(?T, {{relay_up, I}, erlang:system_time(second)}),
    {noreply, S#{rfails := F#{I => 0}}};
handle_info({relay, I, false}, S = #{rfails := F}) ->
    N = maps:get(I, F, 0) + 1,
    N >= ?FAILS andalso ets:delete(?T, {relay_up, I}),
    N >= ?FAILS andalso ets:insert_new(?T, {{relay, I}, erlang:system_time(second)}) andalso
        logger:warning("relay ~p does not reach its server, no new viewers are sent to it", [I]),
    {noreply, S#{rfails := F#{I => N}}};
handle_info(_, S) -> {noreply, S}.

relays() ->
    Me = self(),
    Rs = [{I, U} || #{<<"id">> := I, <<"url">> := U, <<"enabled">> := true} <- np_cluster:relays()],
    Ids = [I || {I, _} <- Rs],
    [ets:delete(?T, K) || {K = {Kind, I}, _} <- ets:tab2list(?T), Kind =:= relay orelse Kind =:= relay_up, not lists:member(I, Ids)],
    [spawn(fun() -> Me ! {relay, I, relay_probe(U)} end) || {I, U} <- Rs],
    ok.

relay_probe(U) ->
    Ssl = [{ssl, [{verify, verify_peer}, {cacerts, public_key:cacerts_get()}, {server_name_indication, host(U)},
                  {customize_hostname_check, [{match_fun, public_key:pkix_verify_hostname_match_fun(https)}]}]}],
    case catch httpc:request(get, {binary_to_list(U) ++ "/np-r/ping", []}, [{timeout, 6000}, {connect_timeout, 4000}, {autoredirect, false} | Ssl],
                             [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, <<"np-relay-ok", _/binary>>}} -> true;
        _ -> false
    end.

host(U) ->
    case uri_string:parse(U) of
        #{host := H} -> binary_to_list(H);
        _ -> disable
    end.

key(I, P) -> <<"np:reach:", (integer_to_binary(I))/binary, ":", (integer_to_binary(P))/binary>>.

%% out of rotation; the main engine forgets the viewers it recently sent there (they would be sent back to it)
out(I, Why, Msg) ->
    ets:insert_new(?T, {{I, Why}, erlang:system_time(second)}) andalso begin
        logger:warning("server ~p: ~s, no new viewers are sent to it", [I, Msg]),
        np_sync:push(1, #{t => lb_down, id => I})
    end.

targets() ->
    [{I, Ip, np_cluster:live_port(S, <<"http">>, <<"http_port">>)}
     || S = #{<<"id">> := I, <<"role">> := R, <<"enabled">> := true, <<"ip">> := Ip} <- np_cluster:servers(), I =/= 1, R =/= <<"main">>, Ip =/= <<>>].

probe(Ip, P) ->
    case inet:parse_address(binary_to_list(Ip)) of
        {ok, A} ->
            case gen_tcp:connect(A, P, [binary, {active, false} | [inet6 || tuple_size(A) =:= 8]], 1500) of
                {ok, So} -> gen_tcp:close(So), true;
                _ -> false
            end;
        _ -> true
    end.
