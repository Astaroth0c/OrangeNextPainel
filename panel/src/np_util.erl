-module(np_util).
-export([env/1, reply/3, reply/4, ok/2, err/3, body/1, raw_body/1, raw_body/2, ip/1, ua/1, now/0, rand_str/1, int/1, int/2, bin/1,
         qs/1, qv/2, qv/3, enc/1, hash_pw/1, check_pw/2, legacy_pw/1, sha512_crypt/3, ctrl/2, internal_key/0, public_base/1, public_base/2, host_base/3, xml/1, sb/1, si/2, ss/1, ip_in/2, geo_hdr/2, same_ip/2, safe_url/1, same/2]).

sb(K) -> np_db:setting(K) =:= true.
si(K, D) -> int(np_db:setting(K), D).
ss(K) -> case np_db:setting(K) of B when is_binary(B) -> B; _ -> <<>> end.

%% ip in a comma/space/newline separated list of IPs or CIDRs
ip_in(Ip, List) ->
    lists:any(fun(E) -> E =:= Ip orelse in_cidr(Ip, E) end,
              binary:split(List, [<<",">>, <<"\n">>, <<" ">>, <<"\r">>, <<";">>], [global, trim_all])).

in_cidr(Ip, Cidr) ->
    case binary:split(Cidr, <<"/">>) of
        [Net, Bits] ->
            case {inet:parse_address(binary_to_list(Ip)), inet:parse_address(binary_to_list(Net))} of
                {{ok, A}, {ok, N}} when tuple_size(A) =:= tuple_size(N) ->
                    W = case tuple_size(A) of 4 -> 8; _ -> 16 end,
                    Len = tuple_size(A) * W,
                    B = min(Len, max(0, int(Bits))),
                    (aint(A, W) bsr (Len - B)) =:= (aint(N, W) bsr (Len - B));
                _ -> false
            end;
        _ -> false
    end.

aint(T, W) -> lists:foldl(fun(X, Acc) -> (Acc bsl W) bor X end, 0, tuple_to_list(T)).


env(K) ->
    case os:getenv(K) of
        false -> error({missing_env, K});
        V -> V
    end.

reply(Req, Code, Body) -> reply(Req, Code, Body, <<"application/json">>).
reply(Req, Code, Body, Ct) ->
    cowboy_req:reply(Code, #{<<"content-type">> => Ct, <<"cache-control">> => <<"no-store">>}, Body, Req).

ok(Req, Term) when is_binary(Term) -> reply(Req, 200, Term);
ok(Req, Term) -> reply(Req, 200, enc(Term)).

err(Req, Code, Msg) -> reply(Req, Code, enc(#{<<"error">> => bin(Msg)})).

enc(T) -> iolist_to_binary(json:encode(T)).

body(Req) ->
    {ok, B, Req2} = read_all(Req, <<>>),
    M = case B of
            <<>> -> #{};
            _ -> try json:decode(B) of V when is_map(V) -> V; V -> #{<<"_">> => V} catch _:_ -> #{} end
        end,
    {M, Req2}.

read_all(Req, Acc) ->
    case cowboy_req:read_body(Req, #{length => 8000000}) of
        {ok, D, R} -> {ok, <<Acc/binary, D/binary>>, R};
        {more, D, R} -> read_all(R, <<Acc/binary, D/binary>>)
    end.

%% an upload chunk as sent (no JSON), up to 32 MB (or Max bytes)
raw_body(Req) -> raw_body(Req, 32000000).
raw_body(Req, Max) -> raw_body(Req, [], 0, Max).
raw_body(Req, Acc, N, Max) ->
    case cowboy_req:read_body(Req, #{length => 8000000, period => 120000}) of
        {ok, D, R} -> {iolist_to_binary(lists:reverse([D | Acc])), R};
        {more, D, R} when N + byte_size(D) < Max -> raw_body(R, [D | Acc], N + byte_size(D), Max);
        {more, _, R} -> {too_big, R}
    end.

ip(Req) ->
    {Peer, _} = cowboy_req:peer(Req),
    case Peer of
        {127, 0, 0, 1} ->
            case cowboy_req:header(<<"x-real-ip">>, Req) of
                undefined -> <<"127.0.0.1">>;
                V -> V
            end;
        _ -> list_to_binary(inet:ntoa(Peer))
    end.

ua(Req) -> cowboy_req:header(<<"user-agent">>, Req, <<>>).

%% country / network / internet provider of the viewer, added by the local streaming engine (trusted from it only)
geo_hdr(Req, H) ->
    case cowboy_req:peer(Req) of
        {{127, 0, 0, 1}, _} -> cowboy_req:header(H, Req, <<>>);
        _ -> <<>>
    end.

%% same viewer address; with Settings > Security > "Match IP by subnet", any address of the same /24 (IPv4) or /64 (IPv6)
same_ip(A, A) -> true;
same_ip(A, B) when is_binary(A), is_binary(B) ->
    sb(<<"ip_subnet_match">>) andalso
        case {inet:parse_address(binary_to_list(A)), inet:parse_address(binary_to_list(B))} of
            {{ok, {X1, X2, X3, _}}, {ok, {X1, X2, X3, _}}} -> true;
            {{ok, {Y1, Y2, Y3, Y4, _, _, _, _}}, {ok, {Y1, Y2, Y3, Y4, _, _, _, _}}} -> true;
            _ -> false
        end;
same_ip(_, _) -> false.

now() -> erlang:system_time(second).

rand_str(N) -> rand_str(N, <<>>).

%% every character equally likely: random bytes above the last full round of the alphabet (56 x 4 = 224) are dropped
rand_str(N, Acc) when byte_size(Acc) >= N -> binary:part(Acc, 0, N);
rand_str(N, Acc) ->
    A = <<"abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789">>,
    rand_str(N, <<Acc/binary, << <<(binary:at(A, X rem 56))>> || <<X>> <= crypto:strong_rand_bytes(N), X < 224 >>/binary>>).

int(V) -> int(V, 0).
int(V, _) when is_integer(V) -> V;
int(V, D) when is_binary(V) -> try binary_to_integer(V) catch _:_ -> D end;
int(V, D) when is_float(V) -> try round(V) catch _:_ -> D end;
int(_, D) -> D.

bin(V) when is_binary(V) -> V;
bin(V) when is_atom(V) -> atom_to_binary(V);
bin(V) when is_integer(V) -> integer_to_binary(V);
bin(V) when is_list(V) -> iolist_to_binary(V);
bin(V) -> iolist_to_binary(io_lib:format("~p", [V])).

qs(Req) -> maps:from_list(cowboy_req:parse_qs(Req)).
qv(Req, K) -> qv(Req, K, undefined).
qv(Req, K, D) ->
    case lists:keyfind(K, 1, cowboy_req:parse_qs(Req)) of
        {_, true} -> D;
        {_, V} -> V;
        false -> D
    end.

%% PBKDF2-SHA256, 210k iterations (OWASP 2023+)
hash_pw(Pw) ->
    Salt = crypto:strong_rand_bytes(16),
    It = 210000,
    H = crypto:pbkdf2_hmac(sha256, bin(Pw), Salt, It, 32),
    iolist_to_binary(["pbkdf2$", integer_to_binary(It), "$", base64:encode(Salt), "$", base64:encode(H)]).

check_pw(Pw, Stored) ->
    case binary:split(Stored, <<"$">>, [global]) of
        [<<"pbkdf2">>, ItB, SaltB, HB] ->
            H = crypto:pbkdf2_hmac(sha256, bin(Pw), base64:decode(SaltB), binary_to_integer(ItB), 32),
            crypto:hash_equals(H, base64:decode(HB));
        %% accounts imported from XC_VM / XUI keep their SHA-512 crypt password until the next sign-in
        [<<>>, <<"6">>, <<"rounds=", R/binary>>, Salt, H] -> sha512_eq(Pw, Salt, binary_to_integer(R), H);
        [<<>>, <<"6">>, Salt, H] -> sha512_eq(Pw, Salt, 5000, H);
        _ -> false
    end.

legacy_pw(<<"$6$", _/binary>>) -> true;
legacy_pw(_) -> false.

sha512_eq(Pw, Salt, Rounds, H) ->
    C = sha512_crypt(bin(Pw), binary:part(Salt, 0, min(16, byte_size(Salt))), max(1000, min(999999999, Rounds))),
    byte_size(C) =:= byte_size(H) andalso crypto:hash_equals(C, H).

%% SHA-512 crypt (glibc $6$)
sha512_crypt(Pw, Salt, Rounds) ->
    PL = byte_size(Pw), SL = byte_size(Salt),
    B = crypto:hash(sha512, <<Pw/binary, Salt/binary, Pw/binary>>),
    A = crypto:hash(sha512, crypt_bits(PL, <<Pw/binary, Salt/binary, (crypt_rep(B, PL))/binary>>, B, Pw)),
    P = crypt_rep(crypto:hash(sha512, binary:copy(Pw, PL)), PL),
    S = crypt_rep(crypto:hash(sha512, binary:copy(Salt, 16 + binary:first(A))), SL),
    crypt_b64(crypt_rounds(0, Rounds, A, P, S)).

crypt_rep(D, N) -> binary:part(binary:copy(D, N div 64 + 1), 0, N).
crypt_bits(0, Acc, _, _) -> Acc;
crypt_bits(N, Acc, B, Pw) -> crypt_bits(N bsr 1, case N band 1 of 1 -> <<Acc/binary, B/binary>>; 0 -> <<Acc/binary, Pw/binary>> end, B, Pw).
crypt_rounds(R, R, C, _, _) -> C;
crypt_rounds(I, R, C, P, S) ->
    X1 = case I band 1 of 1 -> P; 0 -> C end,
    X2 = case I rem 3 of 0 -> <<>>; _ -> S end,
    X3 = case I rem 7 of 0 -> <<>>; _ -> P end,
    X4 = case I band 1 of 1 -> C; 0 -> P end,
    crypt_rounds(I + 1, R, crypto:hash(sha512, <<X1/binary, X2/binary, X3/binary, X4/binary>>), P, S).
crypt_b64(C) ->
    T = [{0,21,42},{22,43,1},{44,2,23},{3,24,45},{25,46,4},{47,5,26},{6,27,48},{28,49,7},{50,8,29},{9,30,51},{31,52,10},
         {53,11,32},{12,33,54},{34,55,13},{56,14,35},{15,36,57},{37,58,16},{59,17,38},{18,39,60},{40,61,19},{62,20,41}],
    By = fun(I) -> binary:at(C, I) end,
    iolist_to_binary([[crypt_chars((By(X) bsl 16) bor (By(Y) bsl 8) bor By(Z), 4) || {X, Y, Z} <- T], crypt_chars(By(63), 2)]).
crypt_chars(_, 0) -> [];
crypt_chars(W, N) -> [binary:at(<<"./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz">>, W band 63) | crypt_chars(W bsr 6, N - 1)].

%% call the Go streamer control API
ctrl(Path, Body) ->
    Url = env("NP_CTRL_URL") ++ Path,
    Hdr = [{"x-np-key", binary_to_list(ctrl_key())}],
    R = case Body of
            undefined -> httpc:request(get, {Url, Hdr}, [{timeout, 5000}], [{body_format, binary}]);
            _ -> httpc:request(post, {Url, Hdr, "application/json", enc(Body)}, [{timeout, 5000}], [{body_format, binary}])
        end,
    case R of
        {ok, {{_, 200, _}, _, B}} -> {ok, B};
        Other -> {error, Other}
    end.

%% the internal key for ctrl auth comes from the closed core; without the core there is no key (no legacy bypass)
ctrl_key() -> list_to_binary(internal_key()).

%% the internal key, as a string: revealed ONLY from the closed core (np_core, sealed store). There is no env
%% fallback here anymore — the core itself imports NP_INTERNAL_KEY from the env once at boot and seals it, so a panel
%% with no working core has no key and cannot drive the engine. This closes the old "run without the core via the
%% plaintext env key" path. Every panel path that needs the key goes through here.
internal_key() ->
    case catch np_core:reveal() of
        K when is_binary(K), byte_size(K) > 0 -> binary_to_list(K);
        _ -> ""
    end.

public_base(Req) -> public_base(Req, auto).

%% Mode http: always the HTTP address (MAG boxes with "Disable SSL"). A request on one of the main server's domains
%% (Servers > Edit server > Domains) or on a reseller's domain keeps that domain; any other gets the first domain of the
%% main server, else its own address.
public_base(Req, Mode) ->
    Host = string:lowercase(case cowboy_req:header(<<"x-forwarded-host">>, Req) of
                                undefined -> cowboy_req:host(Req);
                                FH -> hd(binary:split(FH, <<":">>))
                            end),
    case np_domains:lookup(Host) of
        {reseller, D} -> np_reseller:dns_base(D);
        {admin, A} -> np_domains:base(A, Req, Mode);
        undefined ->
            case np_domains:default() of
                <<>> -> host_base(Host, Req, Mode);
                H -> np_domains:base(H, Req, Mode)
            end
    end.

%% a host alone with this server's ports: HTTPS for apps on HTTPS when "Keep protocol" is on (Req none = HTTP)
host_base(Host, Req, Mode) ->
    case Mode =/= http andalso Req =/= none andalso cowboy_req:header(<<"x-forwarded-proto">>, Req) =:= <<"https">> andalso sb(<<"keep_protocol">>) of
        true -> <<"https://", Host/binary, ":", (integer_to_binary(si(<<"https_port">>, 25463)))/binary>>;
        false -> <<"http://", Host/binary, ":", (integer_to_binary(si(<<"edge_port">>, 25461)))/binary>>
    end.

xml(B) ->
    B1 = binary:replace(bin(B), <<"&">>, <<"&amp;">>, [global]),
    B2 = binary:replace(B1, <<"<">>, <<"&lt;">>, [global]),
    B3 = binary:replace(B2, <<">">>, <<"&gt;">>, [global]),
    binary:replace(B3, <<"\"">>, <<"&quot;">>, [global]).

%% constant-time comparison of two secrets
same(A, B) when is_binary(A), is_binary(B), byte_size(A) =:= byte_size(B) -> crypto:hash_equals(A, B);
same(_, _) -> false.

%% addresses an admin typed (EPG, webhook): anywhere except this server's private services and the cloud metadata address
-define(PRIVATE_PORTS, [5432, 6379, 6390, 3306, 27017, 4369, 25500, 25501, 25599]).
safe_url(Url) ->
    case uri_string:parse(unicode:characters_to_list(Url)) of
        #{scheme := Sc, host := H} = U when Sc =:= "http"; Sc =:= "https" ->
            Port = maps:get(port, U, case Sc of "https" -> 443; _ -> 80 end),
            Host = string:trim(H, both, "[]"),
            Ips = case inet:parse_address(Host) of
                      {ok, Ip} -> [Ip];
                      _ -> lists:append([case inet:getaddrs(Host, F) of {ok, L} -> L; _ -> [] end || F <- [inet, inet6]])
                  end,
            case [Ip || Ip <- Ips, blocked_dest(Ip, Port)] of
                [] -> ok;
                _ -> {error, <<"this address points to a private service of the server or to the cloud metadata service">>}
            end;
        _ -> {error, <<"must be an address starting with http:// or https://">>}
    end.

blocked_dest({169, 254, _, _}, _) -> true;
blocked_dest({100, 100, 100, 200}, _) -> true;
blocked_dest({16#fd00, 16#ec2, 0, 0, 0, 0, 0, 16#254}, _) -> true;
blocked_dest({A, _, _, _, _, _, _, _}, _) when A band 16#ffc0 =:= 16#fe80 -> true;
blocked_dest({0, 0, 0, 0, 0, 16#ffff, AB, CD}, P) -> blocked_dest({AB bsr 8, AB band 255, CD bsr 8, CD band 255}, P);
blocked_dest(Ip, P) ->
    lists:member(P, ?PRIVATE_PORTS) andalso
        (element(1, Ip) =:= 127 orelse Ip =:= {0, 0, 0, 0} orelse Ip =:= {0, 0, 0, 0, 0, 0, 0, 1} orelse Ip =:= {0, 0, 0, 0, 0, 0, 0, 0}
         orelse lists:member(Ip, case inet:getifaddrs() of {ok, L} -> [X || {_, O} <- L, {addr, X} <- O]; _ -> [] end)).
