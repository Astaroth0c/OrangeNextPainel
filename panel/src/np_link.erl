-module(np_link).
%% Encrypted link between the main server and its load balancers: TLS 1.3 on each server's own HTTP port, every server
%% known by the SHA-256 of its self-signed certificate, handed over SSH at install / update (no certificate authority).
-export([ensure/0, main_fp/0, new_pair/0, pem_fp/1, http_opts/2, verify/3, allowed/2, pins/0, grace/0, pin_delay/0]).
-include_lib("public_key/include/public_key.hrl").

%% plain HTTP from a load balancer stays accepted this long after its link was set up (the engine before the update
%% finishes its last viewers), then only the encrypted link is
-define(GRACE_S, 6 * 3600).
-define(PIN_DELAY_S, 600).

grace() -> ?GRACE_S.
pin_delay() -> ?PIN_DELAY_S.

dir() -> os:getenv("NP_LINK_DIR", "/var/lib/nexpanel/link").

%% the main server's own certificate: made once and kept (the load balancers know it)
ensure() ->
    C = filename:join(dir(), "cert.pem"),
    K = filename:join(dir(), "key.pem"),
    case filelib:is_regular(C) andalso filelib:is_regular(K) of
        true -> ok;
        false ->
            {CP, KP, _} = new_pair(),
            ok = filelib:ensure_dir(C),
            _ = file:change_mode(dir(), 8#700),
            ok = write(K, KP),
            ok = write(C, CP)
    end,
    persistent_term:erase(np_link_main),
    ok.

write(F, B) ->
    T = F ++ ".tmp",
    ok = file:write_file(T, B),
    ok = file:change_mode(T, 8#600),
    file:rename(T, F).

%% {CertPem, KeyPem, Fingerprint}: P-256 key, self-signed certificate (its validity is not what makes it trusted, the pin is)
new_pair() ->
    Key = #'ECPrivateKey'{publicKey = Pub} = public_key:generate_key({namedCurve, ?secp256r1}),
    Name = {rdnSequence, [[#'AttributeTypeAndValue'{type = ?'id-at-commonName', value = {utf8String, <<"NexPanel link">>}}]]},
    Now = calendar:datetime_to_gregorian_seconds(calendar:universal_time()),
    {{Y, Mo, D}, _} = calendar:gregorian_seconds_to_datetime(Now - 86400),
    Tbs = #'OTPTBSCertificate'{
             version = v3,
             serialNumber = binary:decode_unsigned(crypto:strong_rand_bytes(8)),
             signature = #'SignatureAlgorithm'{algorithm = ?'ecdsa-with-SHA256'},
             issuer = Name,
             subject = Name,
             validity = #'Validity'{notBefore = {utcTime, lists:flatten(io_lib:format("~2..0b~2..0b~2..0b000000Z", [Y rem 100, Mo, D]))},
                                    notAfter = {generalTime, lists:flatten(io_lib:format("~4..0b~2..0b~2..0b000000Z", [Y + 30, Mo, min(D, 28)]))}},
             subjectPublicKeyInfo = #'OTPSubjectPublicKeyInfo'{
                                       algorithm = #'PublicKeyAlgorithm'{algorithm = ?'id-ecPublicKey', parameters = {namedCurve, ?secp256r1}},
                                       subjectPublicKey = #'ECPoint'{point = Pub}},
             extensions = asn1_NOVALUE},
    Der = public_key:pkix_sign(Tbs, Key),
    {public_key:pem_encode([{'Certificate', Der, not_encrypted}]), public_key:pem_encode([public_key:pem_entry_encode('ECPrivateKey', Key)]), fp(Der)}.

fp(Der) -> binary:encode_hex(crypto:hash(sha256, Der), lowercase).

pem_fp(Pem) ->
    [{'Certificate', Der, _} | _] = public_key:pem_decode(Pem),
    fp(Der).

main() ->
    case persistent_term:get(np_link_main, undefined) of
        undefined ->
            {ok, CP} = file:read_file(filename:join(dir(), "cert.pem")),
            {ok, KP} = file:read_file(filename:join(dir(), "key.pem")),
            [{'Certificate', Der, _}] = public_key:pem_decode(CP),
            [{'ECPrivateKey', KDer, _}] = public_key:pem_decode(KP),
            M = {fp(Der), Der, {'ECPrivateKey', KDer}},
            persistent_term:put(np_link_main, M),
            M;
        M -> M
    end.

main_fp() -> element(1, main()).

%% httpc options for a call to a server's engine: TLS pinned to its certificate once its link is set up
http_opts(#{<<"link_fp">> := Fp}, Opts) when byte_size(Fp) =:= 64 ->
    {_, Der, Key} = main(),
    [{ssl, [{verify, verify_peer}, {cacerts, [Der]}, {verify_fun, {fun ?MODULE:verify/3, Fp}}, {cert, Der}, {key, Key}, {versions, ['tlsv1.3']},
            {server_name_indication, "np-link.invalid"}, {alpn_advertised_protocols, [<<"np-link">>, <<"http/1.1">>]}]} | Opts];
http_opts(_, Opts) -> Opts.

%% the only certificate accepted is the one pinned for that server
verify(Cert, valid_peer, Fp) -> pin(Cert, Fp);
verify(Cert, {bad_cert, _}, Fp) -> pin(Cert, Fp);
verify(_, {extension, _}, Fp) -> {unknown, Fp};
verify(_, valid, Fp) -> {valid, Fp}.

pin(Cert, Fp) ->
    F = fp(public_key:pkix_encode('OTPCertificate', Cert, otp)),
    case byte_size(Fp) =:= 64 andalso crypto:hash_equals(F, Fp) of
        true -> {valid, Fp};
        false -> {fail, unknown_link_certificate}
    end.

%% a load balancer whose link is set up must use it (its certificate, as seen by the main server's engine)
allowed(N, Fp) ->
    case [S || S = #{<<"id">> := I} <- np_cluster:servers(), I =:= N] of
        [#{<<"link_fp">> := <<>>}] -> true;
        [#{<<"link_fp">> := L}] when is_binary(Fp) -> byte_size(Fp) =:= byte_size(L) andalso crypto:hash_equals(Fp, L);
        [#{<<"link_since">> := Since}] -> erlang:system_time(second) - Since < ?GRACE_S;
        _ -> false
    end.

%% certificates of the servers with a link, for the relays between servers (a new link counts after a few minutes,
%% once its engine uses it)
pins() ->
    Now = erlang:system_time(second),
    Lbs = maps:from_list([{integer_to_binary(I), F} || #{<<"id">> := I, <<"link_fp">> := F, <<"link_since">> := S} <- np_cluster:servers(),
                                                    I =/= 1, F =/= <<>>, Now - S > ?PIN_DELAY_S]),
    try Lbs#{<<"1">> => main_fp()} catch _:_ -> Lbs end.
