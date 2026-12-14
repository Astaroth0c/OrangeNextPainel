-module(np_s3).
-export([put_file/5]).

%% Cliente S3 mínimo (um PUT por objeto, assinatura SigV4) para enviar o backup
%% agendado para qualquer storage compatível (AWS S3, Cloudflare R2, MinIO, Backblaze B2).
%% Endpoint sem esquema, ex.: s3.us-east-1.amazonaws.com (path-style: endpoint/bucket/chave).

put_file(Endpoint, Bucket, Key, Creds, Path) ->
    {AccessKey, SecretKey, Region} = Creds,
    {ok, Body} = file:read_file(Path),
    Host = host(Endpoint),
    Url = "https://" ++ Host ++ "/" ++ Bucket ++ "/" ++ binary_to_list(Key),
    Now = calendar:system_time_to_universal_time(os:system_time(second), 0),
    AmzDate = fmt_amz(Now),
    DateS = string:slice(AmzDate, 0, 8),
    PayloadHash = binary_to_list(binary:encode_hex(crypto:hash(sha256, Body), lowercase)),
    Canonical = lists:flatten(
        ["PUT\n/", Bucket, "/", binary_to_list(Key), "\n\n",
         "host:", Host, "\nx-amz-content-sha256:", PayloadHash, "\nx-amz-date:", AmzDate, "\n",
         "\nhost;x-amz-content-sha256;x-amz-date\n", PayloadHash]),
    CanonicalHash = binary_to_list(binary:encode_hex(crypto:hash(sha256, Canonical), lowercase)),
    Scope = DateS ++ "/" ++ Region ++ "/s3/aws4_request",
    StringToSign = lists:flatten(["AWS4-HMAC-SHA256\n", AmzDate, "\n", Scope, "\n", CanonicalHash]),
    KDate = crypto:mac(hmac, sha256, <<"AWS4", SecretKey/binary>>, DateS),
    KRegion = crypto:mac(hmac, sha256, KDate, Region),
    KService = crypto:mac(hmac, sha256, KRegion, <<"s3">>),
    KSigning = crypto:mac(hmac, sha256, KService, <<"aws4_request">>),
    Signature = binary_to_list(binary:encode_hex(crypto:mac(hmac, sha256, KSigning, StringToSign), lowercase)),
    Auth = lists:flatten(["AWS4-HMAC-SHA256 Credential=", AccessKey, "/", Scope,
                          ", SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=", Signature]),
    Hdr = [{"host", Host}, {"x-amz-content-sha256", PayloadHash}, {"x-amz-date", AmzDate},
           {"authorization", Auth}, {"user-agent", "NexPanel"}],
    application:ensure_all_started(inets),
    application:ensure_all_started(ssl),
    case httpc:request(put, {Url, Hdr, "application/octet-stream", Body}, [{timeout, 600000}, {connect_timeout, 15000}], [{body_format, binary}]) of
        {ok, {{_, 200, _}, _, _}} -> ok;
        {ok, {{_, Code, _}, _, Resp}} -> {error, iolist_to_binary(["S3 ", integer_to_list(Code), ": ", short(Resp)])};
        {error, E} -> {error, iolist_to_binary(["S3: ", np_util:bin(io_lib:format("~p", [E]))])}
    end.

host(E) ->
    S = string:strip(binary_to_list(np_util:bin(E)), both, $/),
    case string:prefix(S, "https://") of
        nomatch -> case string:prefix(S, "http://") of nomatch -> S; Rest -> Rest end;
        Rest -> Rest
    end.

short(B) when byte_size(B) > 200 -> binary:part(B, 0, 200);
short(B) -> B.

fmt_amz({{Y, Mo, D}, {H, Mi, S}}) ->
    io_lib:format("~4..0B~2..0B~2..0BT~2..0B~2..0B~2..0BZ", [Y, Mo, D, H, Mi, S]).
