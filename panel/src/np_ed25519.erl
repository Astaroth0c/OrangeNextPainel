%% Ed25519 (RFC 8032) em Erlang puro — apenas assinatura e chave pública.
%% Usado por np_core:gw_sign/1 para as assinaturas verificadas pelo motor
%% de streaming (streamer/gateway.go, ed25519.Verify). Determinístico,
%% sem dependências externas além de crypto:hash/2 (SHA-512).
-module(np_ed25519).
-export([pub_from_seed/1, sign/2]).

-define(Q,  57896044618658097711785492504343953926634992332820282019728792003956564819949).
-define(L,  7237005577332262213973186563042994240857116359379907606001950938285454250989).
-define(D,  37095705934669439343138083508754565189542113879843219016388785533085940283555).
-define(BX, 15112221349535400772501151409588531511454012693041857206046113283949847762202).
-define(BY, 46316835694926478169428394003475163141307993866256225615783033603165251855960).

-define(B, base_point()).

pub_from_seed(Seed) when byte_size(Seed) =:= 32 ->
    <<A0:32/binary, _/binary>> = crypto:hash(sha512, Seed),
    A = clamp_key(A0),
    encode(mul(le_int(A))).

sign(Seed, Msg) when byte_size(Seed) =:= 32 ->
    <<A0:32/binary, Prefix:32/binary, _/binary>> = crypto:hash(sha512, Seed),
    A = le_int(clamp_key(A0)),
    Pub = encode(mul(A)),
    R = mod(le_int(crypto:hash(sha512, <<Prefix/binary, Msg/binary>>)), ?L),
    EncR = encode(mul(R)),
    K = mod(le_int(crypto:hash(sha512, <<EncR/binary, Pub/binary, Msg/binary>>)), ?L),
    S = mod(R + K * A, ?L),
    <<EncR/binary, (le_bin(S, 32))/binary>>.

clamp_key(<<B0, Mid:30/binary, B31>>) ->
    <<(B0 band 248), Mid/binary, (B31 band 127 bor 64)>>.

base_point() -> {?BX, ?BY, 1, mod(?BX * ?BY)}.

mul(S) -> mul(S, 255, {0, 1, 1, 0}).

mul(_S, -1, Acc) -> Acc;
mul(S, I, Acc) ->
    Acc2 = add_point(Acc, Acc),
    Acc3 = case S band (1 bsl I) of
               0 -> Acc2;
               _ -> add_point(Acc2, ?B)
           end,
    mul(S, I - 1, Acc3).

add_point({X1, Y1, Z1, T1}, {X2, Y2, Z2, T2}) ->
    A = mod((Y1 - X1) * (Y2 - X2)),
    B = mod((Y1 + X1) * (Y2 + X2)),
    C = mod(2 * T1 * T2 * ?D),
    D = mod(2 * Z1 * Z2),
    E = B - A,
    F = D - C,
    G = D + C,
    H = B + A,
    {mod(E * F), mod(G * H), mod(F * G), mod(E * H)}.

encode({X, Y, Z, _T}) ->
    Zi = inv(Z),
    Xn = mod(X * Zi),
    Yn = mod(Y * Zi),
    Yb = le_bin(Yn, 32),
    case Xn band 1 of
        0 -> Yb;
        1 -> <<Head:31/binary, Last>> = Yb, <<Head/binary, (Last bor 128)>>
    end.

mod(X) when X >= 0 -> X rem ?Q;
mod(X) -> (X rem ?Q) + ?Q.

mod(X, M) ->
    Y = X rem M,
    case Y < 0 of
        true -> Y + M;
        false -> Y
    end.

inv(X) -> pow(X, ?Q - 2, 1).

pow(_B, 0, Acc) -> Acc;
pow(B, E, Acc) ->
    Acc2 = case E band 1 of
               1 -> mod(Acc * B);
               0 -> Acc
           end,
    pow(mod(B * B), E bsr 1, Acc2).

le_int(Bin) ->
    lists:foldl(fun(B, Acc) -> (Acc bsl 8) bor B end, 0, lists:reverse(binary_to_list(Bin))).

le_bin(I, N) ->
    iolist_to_binary(lists:reverse(le_bin(I, N, []))).

le_bin(_I, 0, Acc) -> Acc;
le_bin(I, N, Acc) -> le_bin(I bsr 8, N - 1, [I band 255 | Acc]).
