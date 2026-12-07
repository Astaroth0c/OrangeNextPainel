-module(np_domains).
-export([parse/1, host/1, base/3, list/1, links/1, add/3, delete/3, set_default/3, recheck/1, check/1, ensure/1,
         lookup/1, probe/1]).

%% Settings > Playlists & API > Domains (like the domain list of XC VM): every address viewers may use, pointed to
%% this server, behind Cloudflare or behind a reverse proxy. The default one (setting public_host) goes in playlists
%% and apps; a request that comes in on another listed domain (or on a reseller's domain) keeps that domain in the
%% links it gets back. A domain is written "tv.example.com" (this server's ports) or as a full address
%% ("https://tv.example.com", "http://tv.example.com:8080") when a proxy in front uses other ports.

-define(BAD, <<"Enter a domain or IP, e.g. tv.example.com, https://tv.example.com or http://tv.example.com:8080">>).

parse(A0) when is_binary(A0) ->
    A = string:lowercase(string:trim(string:trim(A0), trailing, "/")),
    case re:run(A, "^(https?://)?(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}|\\d{1,3}(\\.\\d{1,3}){3})(:\\d{1,5})?$", [{capture, none}]) of
        match -> {ok, A};
        nomatch -> error
    end;
parse(_) -> error.

%% the host name alone (no scheme, port or path), lower case
host(A) ->
    R = case binary:split(A, <<"://">>) of [_, X] -> X; [X] -> X end,
    string:lowercase(hd(binary:split(hd(binary:split(R, <<"/">>)), <<":">>))).

%% the address written in links: a full address as it is, a host alone with this server's ports
base(A, Req, Mode) ->
    case binary:split(A, <<"://">>) of
        [<<"https">>, R] when Mode =:= http -> <<"http://", (host(R))/binary>>;
        [_, _] -> A;
        [_] -> case binary:match(A, <<":">>) of
                   nomatch -> np_util:host_base(A, Req, Mode);
                   _ -> <<"http://", A/binary>>
               end
    end.

%% the domain a request came in on, when it is one of the admin's or a reseller's: {admin | reseller, Address}
lookup(Host) -> maps:get(Host, index(), undefined).

index() ->
    Now = erlang:system_time(second),
    case np_cache:lget(domains) of
        {Ts, Ix} when Ts + 30 > Now -> Ix;
        _ ->
            %% a database not migrated yet must never break playlists: no listed domain then
            Ix = try
                     Res = [{host(D), {reseller, D}} || #{<<"dns">> := D} <- np_db:rows("SELECT dns FROM users WHERE role = 'reseller' AND dns <> ''", [])],
                     Adm = [{host(A), {admin, A}} || #{<<"address">> := A} <- np_db:rows("SELECT address FROM domains", [])],
                     maps:from_list(Res ++ Adm)
                 catch _:_ -> #{}
                 end,
            np_cache:lput(domains, {Now, Ix}),
            Ix
    end.

changed() -> np_cache:ldel(domains), np_cache:ldel(settings), np_cache:bump().

default() -> case np_db:setting(<<"public_host">>) of D when is_binary(D) -> D; _ -> <<>> end.

list(Req) ->
    Def = default(),
    Rows = np_db:rows("SELECT id, address, check_status, check_detail, extract(epoch FROM checked_at)::bigint AS checked_at FROM domains ORDER BY id", []),
    #{<<"default">> => Def,
      <<"rows">> => [R#{<<"base">> => base(A, Req, auto), <<"default">> => A =:= Def} || #{<<"address">> := A} = R <- Rows]}.

%% the addresses offered when copying a line's links (default first)
links(Req) ->
    #{<<"rows">> := Rows} = list(Req),
    L = [maps:with([<<"address">>, <<"base">>, <<"default">>], R) || R <- Rows],
    [R || #{<<"default">> := true} = R <- L] ++ [R || #{<<"default">> := false} = R <- L].

add(A0, U, Ip) ->
    case parse(A0) of
        error -> {error, ?BAD};
        {ok, A} ->
            case np_db:q("INSERT INTO domains(address) VALUES ($1) ON CONFLICT (address) DO NOTHING RETURNING id", [A]) of
                {ok, 1, _, [{Id}]} ->
                    np_log:act(U, Ip, <<"create">>, <<"domains">>, Id, #{<<"address">> => A}),
                    changed(),
                    recheck(Id);
                {ok, 0, _, _} -> {error, <<"This domain is already in the list">>};
                E -> E
            end
    end.

delete(Id, U, Ip) ->
    case np_db:rows("DELETE FROM domains WHERE id = $1 RETURNING address", [Id]) of
        [#{<<"address">> := A}] ->
            %% the default one removed: playlists go back to the address the app connected with
            A =:= default() andalso store_default(<<>>),
            np_log:act(U, Ip, <<"delete">>, <<"domains">>, Id, #{<<"address">> => A}),
            changed(),
            ok;
        _ -> {error, <<"Unknown domain">>}
    end.

%% "" = no default: the address the app connected with
set_default(<<>>, U, Ip) ->
    store_default(<<>>), np_log:act(U, Ip, <<"update">>, <<"domains">>, 0, #{<<"default">> => <<>>}), changed(), ok;
set_default(A0, U, Ip) ->
    case parse(A0) of
        {ok, A} ->
            case np_db:val("SELECT id FROM domains WHERE address = $1", [A]) of
                Id when is_integer(Id) ->
                    store_default(A), np_log:act(U, Ip, <<"update">>, <<"domains">>, Id, #{<<"default">> => A}), changed(), ok;
                _ -> {error, <<"Add this domain to the list first">>}
            end;
        error -> {error, ?BAD}
    end.

store_default(A) ->
    np_db:q("INSERT INTO settings(key, value) VALUES ('public_host', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [np_util:enc(A)]).

%% a domain made the playlist domain elsewhere (main server > SSL "Use this domain in playlists"): listed too
ensure(D) ->
    case parse(D) of
        {ok, A} -> np_db:q("INSERT INTO domains(address) VALUES ($1) ON CONFLICT (address) DO NOTHING", [A]), changed();
        error -> ok
    end.

recheck(Id) ->
    case np_db:val("SELECT address FROM domains WHERE id = $1", [Id]) of
        A when is_binary(A) ->
            #{<<"status">> := St, <<"detail">> := Dt} = check(A),
            np_db:q("UPDATE domains SET check_status = $2, check_detail = $3, checked_at = now() WHERE id = $1", [Id, St, Dt]),
            ok;
        _ -> {error, <<"Unknown domain">>}
    end.

%% indicative only, the domain is kept whatever the answer: does it reach this panel at the address of the links?
check(A) ->
    Base = base(A, none, auto),
    H = host(A),
    Ips = case inet:getaddrs(binary_to_list(H), inet) of {ok, L} -> [list_to_binary(inet:ntoa(I)) || I <- L]; _ -> [] end,
    Ours = [Ip || #{<<"ip">> := Ip} <- np_db:rows("SELECT ip FROM servers", [])],
    Points = lists:any(fun(I) -> lists:member(I, Ours) end, Ips),
    Via = case Ips =/= [] andalso np_util:safe_url(Base) =:= ok of true -> probe(Base); false -> none end,
    {St, Dt} = case {Via, Points} of
        {cloudflare, _} -> {<<"cloudflare">>, ["Reaches this server through Cloudflare at ", Base]};
        {proxy, true} -> {<<"direct">>, ["Points to this server and answers at ", Base]};
        {proxy, false} -> {<<"proxy">>, ["Reaches this server through a proxy at ", Base]};
        {none, true} -> {<<"port_closed">>, ["Points to this server, but nothing answers at ", Base,
                                             ": open that port, or write the address with the port your proxy uses"]};
        {none, false} when Ips =:= [] -> {<<"no_dns">>, ["No DNS record found for ", H, " yet"]};
        {none, false} -> {<<"unreachable">>, ["No answer from this server at ", Base,
                                              ": check the DNS record or the proxy (it can take a few minutes after a change)"]}
    end,
    #{<<"address">> => A, <<"base">> => Base, <<"status">> => St, <<"detail">> => iolist_to_binary(Dt)}.

%% the panel answers a one-time code at Base/api/ssl_probe/<code>: cloudflare | proxy (direct or any proxy) | none
probe(Base) ->
    Code = binary:encode_hex(crypto:strong_rand_bytes(12)),
    np_cache:lput({ssl_probe, Code}, erlang:monotonic_time(second) + 60),
    Url = binary_to_list(iolist_to_binary([Base, "/api/ssl_probe/", Code])),
    Ssl = [{ssl, [{verify, verify_peer}, {cacerts, public_key:cacerts_get()},
                  {customize_hostname_check, [{match_fun, public_key:pkix_verify_hostname_match_fun(https)}]}]}],
    R = (catch httpc:request(get, {Url, [{"user-agent", "NexPanel-domain-check"}]},
                             [{timeout, 10000}, {connect_timeout, 6000}, {autoredirect, true} | Ssl], [{body_format, binary}])),
    np_cache:ldel({ssl_probe, Code}),
    case R of
        {ok, {{_, 200, _}, Hs, Body}} when Body =:= <<"np-", Code/binary>> ->
            case lists:keymember("cf-ray", 1, Hs) of true -> cloudflare; false -> proxy end;
        _ -> none
    end.
