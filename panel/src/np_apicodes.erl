-module(np_apicodes).
-export([route/2, validate/2, used_by_api/1, invalidate/0]).

%% API addresses, like XC VM's "Admin API" / "Reseller API" access codes: the Trial and Line APIs also answer at
%% /CODE/trial_api and /CODE/line_api, for the API keys of the code's kind (admin / reseller) and from its allowed IPs
%% (plus the API's own callers check). Their own list (API page), never the panel's sign-in addresses; turned off, not deleted.
-define(APIS, [<<"trial_api">>, <<"trial_api.php">>, <<"line_api">>, <<"line_api.php">>]).

codes() ->
    case np_cache:lget(api_codes) of
        undefined -> np_cache:lput(api_codes, np_db:rows("SELECT id, code, kind, whitelist FROM api_codes WHERE enabled", []));
        L -> L
    end.

invalidate() -> np_cache:ldel(api_codes).

%% the request is for an API address: answered here; otherwise skip (the panel's own routes)
route(P, Req) ->
    case binary:split(P, <<"/">>, [global, trim_all]) of
        [Code, Api] ->
            case lists:member(Api, ?APIS) andalso [C || C = #{<<"code">> := X} <- codes(), X =:= Code] of
                [#{<<"kind">> := Kind} = C] ->
                    case ip_ok(C, Req) of
                        true when Api =:= <<"trial_api">>; Api =:= <<"trial_api.php">> -> np_xcapi:trial(Req, Kind);
                        true -> np_xcapi:line(Req, Kind);
                        false -> cowboy_req:reply(404, #{<<"content-type">> => <<"text/plain">>}, <<"404 Not Found">>, Req)
                    end;
                _ -> skip
            end;
        _ -> skip
    end.

%% a reseller address is shared by every reseller: their allowed IPs are on their own key (My account), not on the address
ip_ok(#{<<"kind">> := <<"reseller">>}, _) -> true;
ip_ok(#{<<"whitelist">> := <<>>}, _) -> true;
ip_ok(#{<<"whitelist">> := W}, Req) -> np_util:ip_in(np_util:ip(Req), W).

%% same rules as the access codes, and one address is either a sign-in address or an API address
validate(#{<<"code">> := C} = B, Id) when is_binary(C) ->
    case np_access:validate(B) of
        ok ->
            case np_db:val("SELECT 1 FROM access_codes WHERE code = $1", [C]) =/= undefined
                 orelse np_db:val("SELECT 1 FROM api_codes WHERE code = $1 AND id IS DISTINCT FROM $2", [C, Id]) =/= undefined of
                true -> {error, <<"This code is already used">>};
                false -> ok
            end;
        E -> E
    end;
validate(_, _) -> ok.

used_by_api(C) when is_binary(C) -> np_db:val("SELECT 1 FROM api_codes WHERE code = $1", [C]) =/= undefined;
used_by_api(_) -> false.
