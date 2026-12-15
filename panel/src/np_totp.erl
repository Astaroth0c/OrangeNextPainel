-module(np_totp).
-export([gen/0, valid/2, otpauth/2, encode/1, decode/1, hotp/2]).

%% TOTP (RFC 6238) em Erlang puro para o 2FA do painel: segredo em Base32 (RFC 4648),
%% SHA-1, passo de 30 s, 6 dígitos, janela de ±1 passo para relógios levemente errados.
%% O mesmo segredo funciona no Google Authenticator, Authy, Aegis e afins (URI otpauth://).

a() -> "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".

%% Segredo novo (20 bytes aleatórios, Base32)
gen() -> encode(crypto:strong_rand_bytes(20)).

encode(Bin0) when is_binary(Bin0) ->
    Len = byte_size(Bin0),
    PadZ = case (Len * 8) rem 5 of 0 -> 0; R -> 5 - R end,
    Bits = Len * 8 + PadZ,
    <<V:Bits>> = <<Bin0/binary, 0:PadZ>>,
    NC = Bits div 5,
    Chars = [lists:nth(X + 1, a()) || <<X:5>> <= <<V:Bits>>],
    EqLen = (8 - NC rem 8) rem 8,
    iolist_to_binary([Chars, lists:duplicate(EqLen, $=)]).

decode(Bin0) when is_binary(Bin0) ->
    S = [C || C <- binary_to_list(Bin0), C =/= $=, C =/= $\s, C =/= $\n, C =/= $\r],
    case length(S) > 0 andalso dec_acc(S, 0) of
        {ok, NB, V} when NB >= 8 ->
            Bytes = NB div 8,
            <<Out:Bytes/binary, _/bitstring>> = <<V:NB>>,
            {ok, Out};
        _ -> {error, bad_base32}
    end;
decode(_) -> {error, bad_base32}.

dec_acc([], NB) -> {ok, NB, 0};
dec_acc(S, _) ->
    dec_vals(S, 0, 0).

dec_vals([], NB, V) -> {ok, NB, V};
dec_vals([C | Rest], NB, V) ->
    case dec_idx(C) of
        false -> {error, bad_char};
        X -> dec_vals(Rest, NB + 5, (V bsl 5) bor X)
    end.

dec_idx(C) -> dec_idx(a(), C, 1).
dec_idx([], _, _) -> false;
dec_idx([C | _], C, I) -> I - 1;
dec_idx([_ | T], C, I) -> dec_idx(T, C, I + 1).

%% URI para o app autenticador
otpauth(SecretB32, User) ->
    U = << <<(uri_c(C))/binary>> || <<C>> <= np_util:bin(User) >>,
    <<"otpauth://totp/OrangeNextPainel:", U/binary,
      "?secret=", SecretB32/binary, "&issuer=OrangeNextPainel&digits=6&period=30">>.

uri_c(C) when C >= $a, C =< $z; C >= $A, C =< $Z; C >= $0, C =< $9;
              C =:= $.; C =:= $-; C =:= $_; C =:= $~ -> <<C>>;
uri_c(C) -> iolist_to_binary(io_lib:format("%~2.16.0b", [C])).

%% (Secret, Enabled) do usuário
secret_of(U) ->
    case np_db:row("SELECT totp_secret, totp_enabled FROM users WHERE id = $1", [np_util:int(maps:get(<<"id">>, U))]) of
        #{<<"totp_secret">> := S, <<"totp_enabled">> := E} -> {S, E};
        _ -> {<<>>, false}
    end.

%% valid(Secret, Code) -> o código serve nesta janela (±1 passo de 30 s)
valid(Secret, Code) when is_binary(Secret), byte_size(Secret) > 0, is_binary(Code) ->
    case decode(Secret) of
        {ok, Key} ->
            Now = os:system_time(second) div 30,
            lists:any(fun(O) -> hotp(Key, O) =:= Code end, [Now - 1, Now, Now + 1]);
        _ -> false
    end;
valid(_, _) -> false.

hotp(Key, Counter) ->
    Mac = crypto:mac(hmac, sha, Key, <<Counter:64/unsigned-big-integer>>),
    <<_:19/binary, Last:8>> = Mac,
    O = Last band 15,
    <<_:O/binary, B1:8, B2:8, B3:8, B4:8, _/binary>> = Mac,
    N = (B1 bsl 24) bor (B2 bsl 16) bor (B3 bsl 8) bor B4,
    Code = (N band 16#7fffffff) rem 1000000,
    iolist_to_binary(io_lib:format("~6..0B", [Code])).
