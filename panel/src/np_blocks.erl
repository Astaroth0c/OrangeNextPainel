-module(np_blocks).
-export([list/0, add/3, delete/1, engine/0, push/0]).

%% admin blocks checked by every engine before any client request: IP or range, app (user agent), network (ASN), country
list() ->
    {ok, J} = np_db:json("SELECT coalesce(json_agg(b ORDER BY b.id DESC), '[]') FROM blocks b", []),
    J.

engine() -> [#{k => K, v => V} || #{<<"kind">> := K, <<"value">> := V} <- np_db:rows("SELECT kind, value FROM blocks", [])].

push() -> np_sync:broadcast(#{t => blocks, v => engine()}).

%% Values: one per line (a pasted list is fine); returns {ok, Added} or {error, Msg}
add(Kind, Values, Note) ->
    case lists:member(Kind, [<<"ip">>, <<"ua">>, <<"asn">>, <<"country">>]) of
        false -> {error, <<"Choose what to block">>};
        true ->
            Vs = [string:trim(V) || V <- binary:split(Values, [<<"\n">>, <<"\r">>, <<",">>], [global])],
            Clean = [V || V <- Vs, V =/= <<>>],
            case [V || V <- Clean, norm(Kind, V) =:= bad] of
                [] when Clean =/= [] ->
                    N = lists:sum([case np_db:q("INSERT INTO blocks(kind, value, note) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
                                                [Kind, norm(Kind, V), Note]) of {ok, C} -> C; _ -> 0 end || V <- lists:usort(Clean)]),
                    push(),
                    {ok, N};
                [] -> {error, <<"Enter at least one value">>};
                [B | _] -> {error, <<"Not valid: ", B/binary>>}
            end
    end.

delete(Id) ->
    {ok, N} = np_db:q("DELETE FROM blocks WHERE id = $1", [Id]),
    push(),
    N.

norm(<<"ip">>, V) ->
    case binary:split(V, <<"/">>) of
        [A] -> case inet:parse_strict_address(binary_to_list(A)) of {ok, _} -> V; _ -> bad end;
        [A, Bits] ->
            case {inet:parse_strict_address(binary_to_list(A)), catch binary_to_integer(Bits)} of
                {{ok, T}, B} when is_integer(B), B >= 8, (tuple_size(T) =:= 4 andalso B =< 32) orelse (tuple_size(T) =:= 8 andalso B =< 128) -> V;
                _ -> bad
            end
    end;
norm(<<"ua">>, V) when byte_size(V) >= 3, byte_size(V) =< 200 -> V;
norm(<<"asn">>, V) ->
    N = string:uppercase(V),
    D = case N of <<"AS", R/binary>> -> R; _ -> N end,
    case catch binary_to_integer(D) of I when is_integer(I), I > 0 -> <<"AS", D/binary>>; _ -> bad end;
norm(<<"country">>, V) ->
    case string:uppercase(V) of <<A, B>> = C when A >= $A, A =< $Z, B >= $A, B =< $Z -> C; _ -> bad end;
norm(_, _) -> bad.
