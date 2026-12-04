-module(np_o11api).
-export([is_route/1, handle/1, schedule/0]).

%% O11 v4 / O11 Pro compatible API: POST /api/login {Username, Password} -> {"Token"}, then "Authorization: <token>" on
%% /api/stream/..., /api/provider/..., /api/server/... (POST + JSON, as O11). Scripts written for O11 drive NexPanel channels:
%% provider = a live category (Id: its name in lower case, letters and digits only, as O11 names providers), stream = a channel
%% of that category (Id: the O11 id it was added with, else the channel's number). Login, password, IPs, on / off: API page.
-define(GROUPS, [<<"login">>, <<"stream">>, <<"streams">>, <<"provider">>, <<"providers">>, <<"server">>, <<"servers">>, <<"account">>,
                 <<"accounts">>, <<"epg">>, <<"job">>, <<"jobs">>, <<"log">>, <<"recording">>, <<"recordings">>, <<"replay">>, <<"user">>,
                 <<"users">>, <<"events">>, <<"vod">>, <<"bootstrap">>, <<"config">>, <<"shutdown">>, <<"search">>, <<"refreshrequest">>,
                 <<"keys">>, <<"logos">>, <<"pairing">>]).
-define(TTL, 7 * 86400).
%% fields kept as the channel's own columns (or only requests); every other O11 stream field is kept as sent (o11 column)
-define(CORE, [<<"Name">>, <<"Manifest">>, <<"ManifestUrl">>, <<"Cdn">>, <<"Keys">>, <<"Autostart">>, <<"OnDemand">>, <<"Enabled">>,
               <<"UserAgent">>, <<"Headers">>, <<"ManifestProxy">>, <<"MediaProxy">>, <<"Proxy">>, <<"LogoUrl">>, <<"LogoBase64">>,
               <<"ProviderId">>, <<"StreamId">>, <<"StreamName">>, <<"Stream">>, <<"_">>, <<"XcId">>, <<"Status">>, <<"Category">>,
               <<"HasKeys">>, <<"HasManifest">>, <<"_s">>, <<"_e">>]).
-define(MASS, [<<"Autostart">>, <<"OnDemand">>, <<"Enabled">>, <<"UserAgent">>, <<"Headers">>, <<"ManifestProxy">>, <<"MediaProxy">>,
               <<"Keys">>, <<"Manifest">>, <<"Type">>, <<"Mode">>, <<"Start">>, <<"End">>]).
-define(SEL, "SELECT s.id, s.name, s.sources, s.drm_keys, s.always_on, s.enabled, s.stopped, s.user_agent, s.headers, s.logo, "
             "s.o11::text AS o11, coalesce((SELECT min(x) FROM unnest(s.server_ids) x), 1) AS srv, "
             "(SELECT url FROM source_proxies p WHERE p.id = s.proxy_id) AS proxy FROM streams s ").

is_route(Rest) -> lists:member(hd(binary:split(Rest, <<"/">>)), ?GROUPS).

handle(Req0) ->
    {B, Req} = body(Req0),
    <<"/api/", P/binary>> = cowboy_req:path(Req),
    Path = binary:split(P, <<"/">>, [global, trim_all]),
    C = np_apikeys:o11(),
    Allowed = lists:member(np_util:ip(Req), maps:get(<<"ips">>, C)),
    case maps:get(<<"enabled">>, C) of
        false -> err(Req, 403, <<"API disabled">>);
        true when not Allowed -> err(Req, 403, <<"forbidden ip">>);
        true when Path =:= [<<"login">>] -> login(Req, B, C);
        true ->
            case token_ok(cowboy_req:header(<<"authorization">>, Req, <<>>), C) of
                false -> err(Req, 401, <<"unauthorized">>);
                true ->
                    try route(Path, B, Req)
                    catch throw:{Code, Msg} -> err(Req, Code, Msg)
                    end
            end
    end.

body(Req) ->
    {B, R} = np_util:body(Req),
    {maps:merge(maps:from_list([{K, V} || {K, V} <- cowboy_req:parse_qs(R), is_binary(V)]), B), R}.

out(Req, M) -> np_xcapi:out(Req, 200, M).
err(Req, Code, Msg) -> np_xcapi:out(Req, Code, #{<<"Error">> => Msg, <<"Message">> => Msg}).
log(Req, What) -> logger:notice("o11 api ~s: ~s", [np_util:ip(Req), What]).

%% ---- login: a token signed with the password (a new password ends every token) ------------------------------------------

login(Req, B, C) ->
    U = str(first([<<"Username">>, <<"username">>, <<"User">>], B, <<>>)),
    P = str(first([<<"Password">>, <<"password">>], B, <<>>)),
    #{<<"user">> := U0, <<"password">> := P0} = C,
    case P0 =/= <<>> andalso same(U, U0) andalso same(P, P0) of
        true ->
            log(Req, "login"),
            out(Req, #{<<"Token">> => token(C, erlang:system_time(second) + ?TTL), <<"IsAdmin">> => true, <<"HasWebAccess">> => false});
        false ->
            log(Req, "login refused"),
            err(Req, 401, <<"invalid username or password">>)
    end.

same(A, B) -> byte_size(A) =:= byte_size(B) andalso crypto:hash_equals(A, B).

token(C, Exp) ->
    E = integer_to_binary(Exp),
    <<E/binary, ".", (sig(C, E))/binary>>.

sig(#{<<"user">> := U, <<"password">> := P}, E) ->
    binary:encode_hex(crypto:mac(hmac, sha256, P, [U, ":", E]), lowercase).

token_ok(H, C) ->
    T = string:trim(case H of <<"Bearer ", X/binary>> -> X; X -> X end),
    case binary:split(T, <<".">>) of
        [E, S] -> np_util:int(E, 0) > erlang:system_time(second) andalso same(S, sig(C, E));
        _ -> false
    end.

%% ---- routes ---------------------------------------------------------------------------------------------------------------

route([<<"server">>, <<"getinfo">>], _, Req) -> out(Req, info());
route([S | _], _, Req) when S =:= <<"servers">>; S =:= <<"server">> -> out(Req, #{<<"Servers">> => [server()]});
route([G], _, Req) when G =:= <<"bootstrap">>; G =:= <<"config">> ->
    out(Req, (info())#{<<"IsAdmin">> => true, <<"HasWebAccess">> => false, <<"MassUpdateParams">> => ?MASS});

route([<<"providers">>], B, Req) -> route([<<"provider">>, <<"get">>], B, Req);
route([<<"provider">>, <<"get">>], B, Req) ->
    N = maps:from_list([{C, K} || #{<<"c">> := C, <<"n">> := K} <- np_db:rows("SELECT category_id AS c, count(*) AS n FROM streams GROUP BY 1", [])]),
    L = [prov(P, maps:get(I, N, 0)) || P = #{<<"id">> := I} <- scope(B)],
    case pid(B) of
        all -> out(Req, #{<<"Providers">> => L});
        _ -> out(Req, #{<<"Providers">> => L, <<"Provider">> => hd(L)})
    end;
route([<<"provider">>, <<"add">>], B, Req) ->
    Name = pname(B),
    lists:any(fun(#{<<"pid">> := X}) -> X =:= slug(Name) end, providers()) andalso throw({409, <<"provider already exists">>}),
    P = new_provider(Name),
    log(Req, ["provider add ", Name]),
    out(Req, (prov(P, 0))#{<<"Message">> => <<"provider added">>});
route([<<"provider">>, <<"edit">>], B, Req) ->
    #{<<"id">> := I} = one(B),
    Name = pname(B),
    np_db:q("UPDATE categories SET name = $2 WHERE id = $1", [I, Name]),
    np_cache:bump(),
    log(Req, ["provider edit ", Name]),
    out(Req, (prov(hd([P || P = #{<<"id">> := X} <- providers(), X =:= I]), length(rows(I))))#{<<"Message">> => <<"provider updated">>});
route([<<"provider">>, <<"delete">>], B, Req) ->
    #{<<"id">> := I, <<"name">> := Name} = one(B),
    rows(I) =:= [] orelse throw({409, <<"this provider still has streams: delete them first">>}),
    np_db:q("DELETE FROM categories WHERE id = $1", [I]),
    np_cache:bump(),
    log(Req, ["provider delete ", Name]),
    out(Req, #{<<"Message">> => <<"provider deleted">>});
route([<<"provider">>, <<"export">>], B, Req) ->
    P = one(B),
    Ss = [conf(R, P) || {_, R} <- targets(B)],
    out(Req, #{<<"Id">> => maps:get(<<"pid">>, P), <<"Name">> => maps:get(<<"name">>, P), <<"Streams">> => Ss});
route([<<"provider">>, <<"exportkeys">>], B, Req) ->
    one(B),
    out(Req, #{<<"Keys">> => lists:usort(lists:append([maps:get(<<"Keys">>, conf(R, P)) || {P, R} <- targets(B)]))});
route([<<"provider">>, <<"exportmanifestandkeys">>], B, Req) ->
    one(B),
    out(Req, #{<<"Streams">> => [maps:with([<<"Id">>, <<"Name">>, <<"Manifest">>, <<"Keys">>], conf(R, P)) || {P, R} <- targets(B)]});
route([<<"provider">>, <<"import">>], B, Req) -> import(B, Req);
route([<<"provider">>, <<"massupdate">>], B, Req) ->
    Param = str(maps:get(<<"Param">>, B, <<>>)),
    lists:member(str(maps:get(<<"Action">>, B, <<>>)), [<<>>, <<"set">>, <<"Set">>, <<"update">>, <<"edit">>])
        orelse throw({400, <<"Action not supported (set)">>}),
    lists:member(Param, ?MASS) orelse throw({400, <<"Param not supported: ", Param/binary>>}),
    one(B),
    need_stream(B),
    Ts = targets(B),
    [edit(R, #{Param => maps:get(<<"Value">>, B, null)}) || {_, R} <- Ts],
    log(Req, io_lib:format("massupdate ~s on ~b streams", [Param, length(Ts)])),
    out(Req, #{<<"Message">> => <<"streams updated">>, <<"Count">> => length(Ts)});
%% O11 housekeeping without a NexPanel counterpart (keys are applied by the channel itself, logos are addresses)
route([<<"provider">>, A], _, Req) when A =:= <<"rescan">>; A =:= <<"pushkeys">>; A =:= <<"cachelogos">>; A =:= <<"config">> ->
    out(Req, #{<<"Message">> => <<"ok">>});

route([<<"stream">>, <<"get">>], B, Req) ->
    out(Req, #{<<"Streams">> => [conf(R, P) || {P, R} <- targets(B), want(R, B)], <<"HasEpg">> => false});
route([<<"streams">>], B, Req) -> route([<<"stream">>, <<"get">>], B, Req);
route([<<"stream">>, <<"status">>], B, Req) ->
    Ts = [{I, status(R, P)} || {P = #{<<"id">> := I}, R} <- targets(B), want(R, B)],
    Ps = [#{<<"Id">> => Pid, <<"Name">> => N, <<"Streams">> => [S || {X, S} <- Ts, X =:= I]}
          || #{<<"id">> := I, <<"pid">> := Pid, <<"name">> := N} <- scope(B)],
    out(Req, #{<<"Providers">> => Ps, <<"RunningStreams">> => length([1 || {_, #{<<"IsStreaming">> := true}} <- Ts])});
route([<<"stream">>, <<"add">>], B, Req) ->
    P = #{<<"id">> := Cat} = one(B),
    S = stream(B),
    Name = case string:trim(str(first([<<"StreamName">>, <<"Name">>], maps:merge(S, B), <<>>))) of
               <<>> -> throw({400, <<"StreamName is required">>});
               N -> N
           end,
    Sid = str(maps:get(<<"Id">>, S, <<>>)),
    Sid =/= <<>> andalso lists:any(fun(R) -> sid(R) =:= Sid end, rows(Cat)) andalso throw({409, <<"stream already exists: ", Sid/binary>>}),
    Id = add(P, Name, S),
    log(Req, io_lib:format("stream add ~s / ~s -> channel ~b", [maps:get(<<"pid">>, P), Name, Id])),
    R = row(Id),
    out(Req, #{<<"Id">> => sid(R), <<"XcId">> => Id, <<"Message">> => <<"stream added">>, <<"Stream">> => conf(R, P)});
route([<<"stream">>, <<"edit">>], B, Req) ->
    {P, #{<<"id">> := Id} = R} = target(B),
    edit(R, stream(B)),
    log(Req, io_lib:format("stream edit ~s / ~s (channel ~b)", [maps:get(<<"pid">>, P), sid(R), Id])),
    out(Req, #{<<"Message">> => <<"stream updated">>, <<"Stream">> => conf(row(Id), P)});
route([<<"stream">>, <<"delete">>], B, Req) ->
    {P, #{<<"id">> := Id} = R} = target(B),
    delete(Id),
    log(Req, io_lib:format("stream delete ~s / ~s (channel ~b)", [maps:get(<<"pid">>, P), sid(R), Id])),
    out(Req, #{<<"Message">> => <<"stream deleted">>, <<"Id">> => sid(R)});
route([<<"stream">>, A], B, Req) when A =:= <<"start">>; A =:= <<"stop">>; A =:= <<"restart">>; A =:= <<"refresh">>; A =:= <<"refreshkeys">> ->
    Act = case A of <<"start">> -> A; <<"stop">> -> A; _ -> <<"restart">> end,
    one(B),
    need_stream(B),
    Ids = lists:usort([I || {_, #{<<"id">> := I}} <- targets(B)]),
    Ok = [np_xaapi:control(Act, I) || I <- Ids],
    log(Req, io_lib:format("stream ~s ~w", [Act, Ids])),
    out(Req, #{<<"Message">> => <<"stream ", Act/binary>>, <<"Count">> => length(Ids), <<"Ok">> => lists:all(fun(X) -> X end, Ok)});
route([<<"stream">>, A], _, Req) when A =:= <<"stoprefresh">>; A =:= <<"flushkeys">> -> out(Req, #{<<"Message">> => <<"ok">>});

route([<<"log">>, <<"get">>], B, Req) ->
    {_, #{<<"id">> := Id}} = target(B),
    N = min(max(np_util:int(maps:get(<<"LinesCount">>, B, 100), 100), 1), 1000),
    L = [iolist_to_binary([T, " [", Lv, "] ", Msg]) || #{<<"t">> := T, <<"level">> := Lv, <<"message">> := Msg} <- lists:reverse(np_db:rows(
            "SELECT to_char(created_at, 'YYYY-MM-DD HH24:MI:SS') AS t, level, message FROM stream_log WHERE stream_id = $1 "
            "ORDER BY id DESC LIMIT $2", [Id, N]))],
    out(Req, #{<<"Logs">> => L, <<"Log">> => iolist_to_binary(lists:join(<<"\n">>, L))});
route([<<"epg">>, <<"get">>], _, Req) -> out(Req, #{<<"Entries">> => [], <<"AvailableDates">> => []});
route([<<"events">> | _], B, Req) ->
    out(Req, #{<<"Events">> => [C || {P, R} <- targets(B), #{<<"Type">> := <<"event">>} = C <- [conf(R, P)]]});
%% accounts, jobs, recordings, users, servers, shutdown...: O11's own machine, nothing to drive in NexPanel
route(_, _, _) -> throw({501, <<"not available on NexPanel">>}).

info() ->
    V = case application:get_key(nexpanel, vsn) of {ok, X} -> list_to_binary(X); _ -> <<>> end,
    #{<<"Version">> => <<"NexPanel ", V/binary, " (O11 compatible API)">>, <<"Id">> => <<"local">>, <<"Name">> => <<"NexPanel">>}.

server() -> #{<<"Id">> => <<"local">>, <<"Name">> => <<"NexPanel">>, <<"IsLocal">> => true}.

%% ---- providers (live categories) -----------------------------------------------------------------------------------------

providers() ->
    {L, _} = lists:foldl(fun(#{<<"id">> := I, <<"name">> := N} = C, {Acc, Seen}) ->
                             S0 = case slug(N) of <<>> -> <<"c", (integer_to_binary(I))/binary>>; X -> X end,
                             S = case maps:is_key(S0, Seen) of true -> <<S0/binary, (integer_to_binary(I))/binary>>; false -> S0 end,
                             {[C#{<<"pid">> => S} | Acc], Seen#{S => true}}
                         end, {[], #{}}, np_db:rows("SELECT id, name FROM categories WHERE kind = 'live' ORDER BY id", [])),
    lists:reverse(L).

slug(N) -> re:replace(string:lowercase(N), "[^a-z0-9]", "", [global, {return, binary}]).

provider(Pid) ->
    case [P || P = #{<<"pid">> := X, <<"id">> := I} <- providers(), X =:= Pid orelse X =:= slug(Pid) orelse integer_to_binary(I) =:= Pid] of
        [P | _] -> P;
        [] -> throw({404, <<"provider not found: ", Pid/binary>>})
    end.

pid(B) ->
    case maps:get(<<"ProviderId">>, B, null) of
        V when V =:= null; V =:= <<>>; V =:= <<"all">> -> all;
        V -> str(V)
    end.

scope(B) -> case pid(B) of all -> providers(); P -> [provider(P)] end.

one(B) -> case pid(B) of all -> throw({400, <<"ProviderId is required">>}); P -> provider(P) end.

pname(B) ->
    P = case maps:get(<<"Provider">>, B, #{}) of M when is_map(M) -> M; _ -> #{} end,
    case string:trim(str(first([<<"ProviderName">>, <<"Name">>], maps:merge(P, B), <<>>))) of
        <<>> -> throw({400, <<"ProviderName is required">>});
        N -> N
    end.

prov(#{<<"id">> := I, <<"name">> := N, <<"pid">> := Pid}, Count) ->
    #{<<"Id">> => Pid, <<"Name">> => N, <<"XcId">> => I, <<"LogoUrl">> => <<>>, <<"StreamsCount">> => Count}.

new_provider(Name) ->
    I = np_db:val("INSERT INTO categories (kind, name) VALUES ('live', $1) RETURNING id", [Name]),
    is_integer(I) orelse throw({500, <<"the provider could not be added">>}),
    np_cache:bump(),
    hd([P || P = #{<<"id">> := X} <- providers(), X =:= I]).

%% an O11 provider file ({"Name", "Streams": [...]}): its streams added, or updated when they are there (same Id, else same name)
import(B, Req) ->
    Cfg = case first([<<"ProviderImportConfig">>, <<"Config">>], B, #{}) of
              M when is_map(M) -> M;
              T when is_binary(T) ->
                  try json:decode(T) of M when is_map(M) -> M; _ -> throw({400, <<"the provider config is not a JSON object">>})
                  catch _:_ -> throw({400, <<"the provider config is not JSON">>})
                  end;
              _ -> throw({400, <<"ProviderImportConfig is required">>})
          end,
    Name = case first([<<"ProviderName">>, <<"Name">>], maps:merge(Cfg, B), undefined) of
               undefined -> filename:rootname(filename:basename(str(maps:get(<<"FileName">>, B, <<>>))));
               N -> string:trim(str(N))
           end,
    Name =:= <<>> andalso throw({400, <<"ProviderName is required">>}),
    P = case [X || X = #{<<"pid">> := Pid} <- providers(), Pid =:= slug(Name)] of [X | _] -> X; [] -> new_provider(Name) end,
    {A, U} = lists:foldl(fun(S, Acc) -> import1(P, S, Acc) end, {0, 0}, [S || S <- list(maps:get(<<"Streams">>, Cfg, [])), is_map(S)]),
    log(Req, io_lib:format("provider import ~s: ~b added, ~b updated", [Name, A, U])),
    out(Req, #{<<"Id">> => maps:get(<<"pid">>, P), <<"Added">> => A, <<"Updated">> => U, <<"Message">> => <<"provider imported">>}).

import1(#{<<"id">> := Cat} = P, S, {A, U}) ->
    Sid = str(maps:get(<<"Id">>, S, <<>>)),
    Nm = string:trim(str(maps:get(<<"Name">>, S, <<>>))),
    case [R || R <- rows(Cat), (Sid =/= <<>> andalso sid(R) =:= Sid) orelse (Sid =:= <<>> andalso maps:get(<<"name">>, R) =:= Nm)] of
        [R | _] -> edit(R, S), {A, U + 1};
        [] when Nm =/= <<>> -> add(P, Nm, S), {A + 1, U};
        [] -> {A, U}
    end.

%% ---- streams (channels of the category) ----------------------------------------------------------------------------------

rows(Cat) -> np_db:rows(?SEL "WHERE s.category_id = $1 OR $1 = ANY(s.category_ids) ORDER BY s.id", [Cat]).

row(Id) -> hd(np_db:rows(?SEL "WHERE s.id = $1", [Id])).

meta(R) ->
    case maps:get(<<"o11">>, R, null) of
        T when is_binary(T) -> try json:decode(T) of M when is_map(M) -> M; _ -> #{} catch _:_ -> #{} end;
        _ -> #{}
    end.

sid(#{<<"id">> := Id} = R) ->
    case maps:get(<<"Id">>, meta(R), <<>>) of
        I when is_binary(I), I =/= <<>> -> I;
        I when is_integer(I) -> integer_to_binary(I);
        _ -> integer_to_binary(Id)
    end.

%% the providers' streams the request names: StreamId one stream (its O11 id or its channel number), "all", "onair" (events on air)
targets(B) ->
    All = [{P, R} || P = #{<<"id">> := C} <- scope(B), R <- rows(C)],
    case maps:get(<<"StreamId">>, B, null) of
        V when V =:= null; V =:= <<>>; V =:= <<"all">> -> All;
        <<"onair">> -> [T || T = {_, R} <- All, onair(R)];
        V ->
            Sid = str(V),
            case [T || T = {_, R} <- All, sid(R) =:= Sid] of
                [] -> case [T || T = {_, #{<<"id">> := I}} <- All, integer_to_binary(I) =:= Sid] of
                          [] -> throw({404, <<"stream not found: ", Sid/binary>>});
                          L -> L
                      end;
                L -> L
            end
    end.

need_stream(B) ->
    maps:get(<<"StreamId">>, B, null) =/= null orelse throw({400, <<"StreamId is required (all for every stream)">>}).

target(B) ->
    case maps:get(<<"StreamId">>, B, null) of
        V when V =:= null; V =:= <<>>; V =:= <<"all">>; V =:= <<"onair">> -> throw({400, <<"StreamId is required">>});
        _ -> hd(targets(B))
    end.

onair(R) ->
    M = meta(R),
    Now = erlang:system_time(second),
    S = t(maps:get(<<"Start">>, M, 0)),
    E = t(maps:get(<<"End">>, M, 0)),
    S > 0 andalso Now >= S andalso (E =:= 0 orelse Now < E).

want(R, B) ->
    T = maps:get(<<"Type">>, meta(R), <<"linear">>),
    Types = case maps:get(<<"StreamType">>, B, <<>>) of
                X when is_binary(X), X =/= <<>>, X =/= <<"all">> -> binary:split(X, <<",">>, [global, trim_all]);
                _ -> any
            end,
    Pat = case maps:get(<<"SearchPattern">>, B, <<>>) of Y when is_binary(Y) -> string:lowercase(Y); _ -> <<>> end,
    (Types =:= any orelse lists:member(T, Types))
        andalso (Pat =:= <<>> orelse binary:match(string:lowercase(maps:get(<<"name">>, R)), Pat) =/= nomatch).

%% a channel as an O11 stream: its O11 fields as sent, the channel's own state over them
conf(#{<<"id">> := Id, <<"name">> := N} = R, #{<<"name">> := Cat}) ->
    M = meta(R),
    Src = case maps:get(<<"sources">>, R) of L when is_list(L) -> L; _ -> [] end,
    U = case Src of [X | _] -> X; [] -> <<>> end,
    Keys = binary:split(str(maps:get(<<"drm_keys">>, R)), [<<"\n">>, <<"\r">>, <<",">>, <<" ">>], [global, trim_all]),
    On = maps:get(<<"always_on">>, R) =:= true,
    maps:merge(maps:without([<<"_s">>, <<"_e">>], M),
               #{<<"Id">> => sid(R), <<"XcId">> => Id, <<"Name">> => N, <<"Type">> => maps:get(<<"Type">>, M, <<"linear">>),
                 <<"Mode">> => maps:get(<<"Mode">>, M, <<"live">>), <<"Manifest">> => U, <<"ManifestUrl">> => U,
                 <<"Cdn">> => [#{<<"ManifestUrl">> => X} || X <- case Src of [_ | More] -> More; [] -> [] end],
                 <<"Keys">> => Keys, <<"HasKeys">> => Keys =/= [], <<"HasManifest">> => U =/= <<>>,
                 <<"Autostart">> => On, <<"OnDemand">> => not On, <<"Enabled">> => maps:get(<<"enabled">>, R) =:= true,
                 <<"UserAgent">> => str(maps:get(<<"user_agent">>, R)), <<"Headers">> => hmap(str(maps:get(<<"headers">>, R))),
                 <<"ManifestProxy">> => str(maps:get(<<"proxy">>, R)), <<"LogoUrl">> => str(maps:get(<<"logo">>, R)), <<"Category">> => Cat}).

hmap(H) ->
    maps:from_list([{string:trim(K), string:trim(V)} || L <- binary:split(H, [<<"\n">>, <<"\r">>], [global, trim_all]),
                                                        [K, V] <- [binary:split(L, <<":">>)]]).

status(#{<<"id">> := Id, <<"srv">> := Srv} = R, P) ->
    {V, Known} = np_xaapi:stat(Srv, integer_to_binary(Id)),
    On = maps:get(<<"always_on">>, R) =:= true,
    St = case {maps:get(<<"enabled">>, R), maps:get(<<"status">>, V, <<>>)} of
             {false, _} -> <<"Disabled">>;
             {_, <<"online">>} -> <<"Running">>;
             {_, <<"connecting">>} -> <<"Starting">>;
             {_, <<"down">>} -> <<"Error">>;
             _ when not Known -> <<"Unknown">>;
             _ when not On -> <<"OnDemand">>;
             _ -> case maps:get(<<"stopped">>, R) of true -> <<"Stopped">>; _ -> <<"Starting">> end
         end,
    Live = St =:= <<"Running">>,
    Up = case Live of true -> max(0, np_util:int(maps:get(<<"uptime">>, V, 0), 0)); false -> 0 end,
    Kbps = case Live of true -> round(num(maps:get(<<"bps">>, V, 0)) / 1000); false -> 0 end,
    Viewers = np_util:int(maps:get(<<"viewers">>, V, 0), 0),
    Color = case St of <<"Running">> -> <<"green">>; <<"Error">> -> <<"red">>; <<"Starting">> -> <<"orange">>; _ -> <<"gray">> end,
    (maps:without([<<"Keys">>, <<"Headers">>, <<"Cdn">>], conf(R, P)))#{
        <<"Status">> => St, <<"StatusColor">> => Color, <<"IsStreaming">> => Live, <<"Running">> => Live orelse St =:= <<"Starting">>,
        <<"Uptime">> => Up, <<"Bw">> => Kbps, <<"Bitrate">> => Kbps, <<"ConnectedClients">> => Viewers, <<"Readers">> => Viewers,
        <<"StreamErrors">> => 0, <<"StreamingUrl">> => <<>>, <<"ServerId">> => Srv}.

num(N) when is_number(N) -> N;
num(_) -> 0.

%% the request's stream: its "Stream" object, or its fields sent flat (Manifest, Keys, Start, End... as O11 scripts do)
stream(B) ->
    Flat = maps:without([<<"ProviderId">>, <<"StreamId">>, <<"Stream">>, <<"_">>], B),
    S = case maps:get(<<"Stream">>, B, null) of M when is_map(M) -> maps:merge(Flat, M); _ -> Flat end,
    case {maps:is_key(<<"Name">>, S), maps:get(<<"StreamName">>, S, null)} of
        {false, N} when is_binary(N), N =/= <<>> -> S#{<<"Name">> => N};
        _ -> S
    end.

%% O11 stream fields -> the channel's columns (only those sent)
cols(S) ->
    {Urls, UrlKeys} = case first([<<"Manifest">>, <<"ManifestUrl">>], S, undefined) of
                          undefined -> {undefined, []};
                          U ->
                              Cdn = [X || #{<<"ManifestUrl">> := X} <- list(maps:get(<<"Cdn">>, S, []))],
                              lists:foldr(fun(X, {Us, Ks}) ->
                                              case string:trim(str(X)) of
                                                  <<>> -> {Us, Ks};
                                                  X1 -> {Cl, K} = np_import:strip_drm(X1), {[Cl | Us], K ++ Ks}
                                              end
                                          end, {[], []}, [U | Cdn])
                      end,
    is_list(Urls) andalso lists:any(fun np_lines:module_ref/1, Urls)
        andalso throw({400, <<"a module cannot be set as source through this API">>}),
    Keys = case maps:find(<<"Keys">>, S) of
               {ok, K0} -> keys(K0) ++ [string:lowercase(X) || X <- UrlKeys];
               error when UrlKeys =/= [] -> [string:lowercase(X) || X <- UrlKeys];
               error -> undefined
           end,
    On = case {maps:find(<<"Autostart">>, S), maps:find(<<"OnDemand">>, S)} of
             {{ok, A}, _} -> bool(A);
             {error, {ok, D}} -> not bool(D);
             _ -> undefined
         end,
    Proxy = case first([<<"ManifestProxy">>, <<"MediaProxy">>, <<"Proxy">>], S, undefined) of
                undefined -> undefined;
                Px -> np_xaapi:proxy(string:trim(str(Px)))
            end,
    Opt = fun(K, F) -> case maps:find(K, S) of {ok, V} -> F(V); error -> undefined end end,
    maps:filter(fun(_, V) -> V =/= undefined end,
                #{<<"name">> => case maps:get(<<"Name">>, S, undefined) of N when is_binary(N), N =/= <<>> -> string:trim(N); _ -> undefined end,
                  <<"sources">> => Urls,
                  <<"drm_keys">> => case Keys of undefined -> undefined; _ -> iolist_to_binary(lists:join(<<"\n">>, lists:usort(Keys))) end,
                  <<"always_on">> => On,
                  <<"enabled">> => Opt(<<"Enabled">>, fun bool/1),
                  <<"user_agent">> => Opt(<<"UserAgent">>, fun str/1),
                  <<"headers">> => Opt(<<"Headers">>, fun headers/1),
                  <<"proxy_id">> => Proxy,
                  <<"logo">> => Opt(<<"LogoUrl">>, fun str/1)}).

keys(K) when is_binary(K) -> keys(binary:split(K, [<<"\n">>, <<"\r">>, <<",">>, <<" ">>, <<";">>], [global, trim_all]));
keys(L) when is_list(L) -> [key1(X) || X <- L, X =/= <<>>, X =/= null];
keys(null) -> [];
keys(_) -> throw({400, <<"Keys: a list of KID:KEY">>}).

key1(M) when is_map(M) ->
    key1(<<(str(first([<<"Kid">>, <<"KeyId">>, <<"kid">>], M, <<>>)))/binary, ":", (str(first([<<"Key">>, <<"key">>, <<"k">>], M, <<>>)))/binary>>);
key1(X) when is_binary(X) ->
    K = string:lowercase(string:trim(X)),
    case re:run(K, "^([0-9a-f]{32}:)?[0-9a-f]{32}$") of
        nomatch -> throw({400, <<"invalid key (KID:KEY, 32 hex digits each): ", K/binary>>});
        _ -> K
    end;
key1(_) -> throw({400, <<"Keys: a list of KID:KEY">>}).

headers(M) when is_map(M) -> hjoin([<<(str(K))/binary, ": ", (str(V))/binary>> || {K, V} <- maps:to_list(M)]);
headers(L) when is_list(L) ->
    hjoin([case X of
               #{} -> <<(str(first([<<"Name">>, <<"Key">>], X, <<>>)))/binary, ": ", (str(first([<<"Value">>], X, <<>>)))/binary>>;
               _ -> str(X)
           end || X <- L]);
headers(B) when is_binary(B) -> iolist_to_binary(string:replace(string:trim(B), "\r\n", "\n", all));
headers(_) -> <<>>.

hjoin(L) -> iolist_to_binary(lists:join(<<"\n">>, [X || X <- L, X =/= <<>>, X =/= <<": ">>])).

%% the O11 fields kept as sent; new times = the event's start / end to do again (an event added after its start runs already)
meta_in(S, Drop, Added) ->
    M = maps:without(Drop ++ ?CORE, S),
    case maps:is_key(<<"Start">>, M) orelse maps:is_key(<<"End">>, M) of
        true -> M#{<<"_s">> => Added andalso t(maps:get(<<"Start">>, M, 0)) =< erlang:system_time(second), <<"_e">> => false};
        false -> M
    end.

add(#{<<"id">> := Cat}, Name, S) ->
    C = cols(S#{<<"Name">> => Name}),
    M = meta_in(S, [], true),
    Srv = case np_db:val("SELECT server_ids FROM streams WHERE (category_id = $1 OR $1 = ANY(category_ids)) AND cardinality(server_ids) > 0 "
                         "ORDER BY id DESC LIMIT 1", [Cat]) of
              [_ | _] = L -> L;
              _ -> [1]
          end,
    G = fun(K, D) -> maps:get(K, C, D) end,
    %% an event that starts later waits stopped for its start (schedule/0)
    Later = G(<<"always_on">>, false) =:= true andalso t(maps:get(<<"Start">>, M, 0)) > erlang:system_time(second),
    Id = np_db:val("INSERT INTO streams (name, category_id, sources, drm_keys, always_on, enabled, user_agent, headers, proxy_id, logo, "
                   "server_ids, stopped, o11) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb) RETURNING id",
                   [G(<<"name">>, Name), Cat, G(<<"sources">>, []), G(<<"drm_keys">>, <<>>), G(<<"always_on">>, false), G(<<"enabled">>, true),
                    G(<<"user_agent">>, <<>>), G(<<"headers">>, <<>>), G(<<"proxy_id">>, null), G(<<"logo">>, <<>>), Srv, Later, np_util:enc(M)]),
    is_integer(Id) orelse throw({500, <<"the stream could not be added">>}),
    np_cache:bump(),
    np_admin:stream_reload(Id),
    Id.

%% like an edit from another screen: the channel restarts only when its sources changed
edit(#{<<"id">> := Id}, S) ->
    C = maps:to_list(cols(S)),
    M = meta_in(S, [<<"Id">>], false),
    Sets = [[", ", K, " = $", integer_to_binary(I + 2)] || {I, {K, _}} <- lists:zip(lists:seq(1, length(C)), C)],
    np_db:q(["UPDATE streams SET o11 = coalesce(o11, '{}'::jsonb) || $2::jsonb", Sets, " WHERE id = $1"], [Id, np_util:enc(M) | [V || {_, V} <- C]]),
    np_cache:bump(),
    np_admin:stream_reload(Id).

delete(Id) ->
    np_admin:ctrl_all("/control", #{<<"action">> => <<"stop">>, <<"id">> => Id}),
    np_db:q("DELETE FROM streams WHERE id = $1", [Id]),
    np_cache:bump().

%% every minute: an event (Start / End) starts at its start when it is Autostart, and stops at its end
schedule() ->
    Now = erlang:system_time(second),
    [due(R, Now) || R <- np_db:rows("SELECT id, always_on, o11::text AS o11 FROM streams WHERE enabled AND (o11 ? 'Start' OR o11 ? 'End')", [])],
    ok.

due(#{<<"id">> := Id, <<"always_on">> := On} = R, Now) ->
    M = meta(R),
    S = t(maps:get(<<"Start">>, M, 0)),
    E = t(maps:get(<<"End">>, M, 0)),
    Mark = fun(K) -> np_db:q(["UPDATE streams SET o11 = o11 || jsonb_build_object('", K, "', true) WHERE id = $1"], [Id]) end,
    Ended = E > 0 andalso Now >= E andalso maps:get(<<"_e">>, M, false) =/= true,
    Start = On =:= true andalso S > 0 andalso Now >= S andalso (E =:= 0 orelse Now < E) andalso maps:get(<<"_s">>, M, false) =/= true,
    if
        Ended -> Mark("_e"), np_xaapi:control(<<"stop">>, Id), logger:notice("o11 api: event ~b ended, stopped", [Id]);
        Start -> Mark("_s"), np_xaapi:control(<<"start">>, Id), logger:notice("o11 api: event ~b started", [Id]);
        true -> ok
    end.

%% O11 times: unix seconds (or milliseconds), or an RFC 3339 date
t(V) when is_integer(V), V > 100000000000 -> V div 1000;
t(V) when is_integer(V) -> V;
t(V) when is_float(V) -> t(round(V));
t(V) when is_binary(V), V =/= <<>> ->
    case np_util:int(V, undefined) of
        undefined -> try calendar:rfc3339_to_system_time(binary_to_list(V)) catch _:_ -> 0 end;
        I -> t(I)
    end;
t(_) -> 0.

%% ---- helpers --------------------------------------------------------------------------------------------------------------

first(Ks, M, D) ->
    case [maps:get(K, M) || K <- Ks, maps:is_key(K, M), maps:get(K, M) =/= null] of
        [V | _] -> V;
        [] -> D
    end.

list(L) when is_list(L) -> L;
list(_) -> [].

str(V) when is_binary(V) -> V;
str(null) -> <<>>;
str(undefined) -> <<>>;
str(V) when is_integer(V); is_atom(V); is_list(V) -> np_util:bin(V);
str(V) when is_float(V) -> float_to_binary(V, [short]);
str(_) -> <<>>.

bool(true) -> true;
bool(false) -> false;
bool(<<"true">>) -> true;
bool(<<"false">>) -> false;
bool(1) -> true;
bool(0) -> false;
bool(_) -> throw({400, <<"true or false expected">>}).
