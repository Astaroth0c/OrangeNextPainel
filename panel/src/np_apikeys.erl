-module(np_apikeys).
-export([init/0, info/0, save/3, reseller/1, save_reseller/4, new_key/0, keys/0, xc_ips/0, xaapi/0, o11/0, role_on/1,
         fill_reseller_keys/0, own/1, own_new_key/2, own_ips/3]).

%% API keys (the API page): the XC VM compatible Trial / Line API (one key per account, users.api_key, callers
%% xc_api_ips) and the XAccel stream API (xaapi_* settings). They lived in /etc/nexpanel/xc_api.json and xaapi.json:
%% read once at the first start of this version, then kept here. A fresh install gets random keys. A key is never
%% deleted from the panel: it can be turned off (api_enabled / xaapi_enabled) and turned on again. The O11 API (np_o11api,
%% 1.2.151): its own login and password (o11_* settings), random on every install, fresh or updated.
-define(XC_FILE, "/etc/nexpanel/xc_api.json").
-define(XA_FILE, "/etc/nexpanel/xaapi.json").
-define(KEYS, [<<"xc_api_ips">>, <<"api_admin_enabled">>, <<"api_reseller_enabled">>, <<"xaapi_enabled">>, <<"xaapi_token">>, <<"xaapi_ips">>, <<"xaapi_write_enabled">>,
               <<"xaapi_apply_wait_ms">>, <<"api_keys_ready">>, <<"reseller_keys_hard">>, <<"o11_enabled">>, <<"o11_user">>, <<"o11_password">>, <<"o11_ips">>,
               <<"reseller_api_base">>]).

%% settings kept out of the generic Settings form (their own page)
keys() -> ?KEYS.

new_key() -> np_util:rand_str(40).

init() ->
    case np_db:val("SELECT 1 FROM settings WHERE key = 'api_keys_ready'", []) of
        undefined ->
            Xc = np_xcapi:conf(?XC_FILE),
            Xa = np_xcapi:conf(?XA_FILE),
            Tok = case maps:get(<<"token">>, Xa, <<>>) of T when is_binary(T), T =/= <<>> -> T; _ -> new_key() end,
            set(#{<<"xc_api_ips">> => ips_of(maps:get(<<"ips">>, Xc, [])),
                  <<"api_admin_enabled">> => true, <<"api_reseller_enabled">> => true,
                  <<"xaapi_enabled">> => true,
                  <<"xaapi_token">> => Tok,
                  <<"xaapi_ips">> => ips_of(maps:get(<<"ips">>, Xa, [])),
                  %% the file's own choice (absent = dry run, as before); a fresh install writes
                  <<"xaapi_write_enabled">> => Xa =:= #{} orelse maps:get(<<"write_enabled">>, Xa, false) =:= true,
                  <<"xaapi_apply_wait_ms">> => np_util:int(maps:get(<<"apply_wait_ms">>, Xa, 2500), 2500)}),
            np_db:q("UPDATE users SET api_key = $1 WHERE id = (SELECT min(id) FROM users WHERE role = 'admin') "
                    "AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND api_key <> '')", [new_key()]),
            set(#{<<"api_keys_ready">> => true}),
            logger:info("API keys in the settings (xc_api.json ~p, xaapi.json ~p)", [Xc =/= #{}, Xa =/= #{}]);
        _ -> ok
    end,
    fill_reseller_keys(),
    harden_reseller_keys(),
    o11_init().

%% every reseller has its own key (resellers imported or made before the keys existed get one)
fill_reseller_keys() ->
    [np_db:q("UPDATE users SET api_key = $1 WHERE id = $2 AND api_key = ''", [new_key(), Id])
     || #{<<"id">> := Id} <- np_db:rows("SELECT id FROM users WHERE role = 'reseller' AND api_key = ''", [])],
    ok.

%% once (1.2.187): reseller keys kept from XC VM (hexadecimal only, or shorter than 40) get a random key like the others
harden_reseller_keys() ->
    case np_db:val("SELECT 1 FROM settings WHERE key = 'reseller_keys_hard'", []) of
        undefined ->
            Ids = [Id || #{<<"id">> := Id} <- np_db:rows("SELECT id FROM users WHERE role = 'reseller' AND api_key <> '' "
                                                         "AND (length(api_key) < 40 OR api_key ~ '^[0-9A-Fa-f]+$')", [])],
            [np_db:q("UPDATE users SET api_key = $1 WHERE id = $2", [new_key(), Id]) || Id <- Ids],
            set(#{<<"reseller_keys_hard">> => true}),
            logger:info("reseller API keys: ~p simple keys replaced by random ones", [length(Ids)]);
        _ -> ok
    end.

%% the O11 API's login: random once (no caller IP until one is added)
o11_init() ->
    case np_db:val("SELECT 1 FROM settings WHERE key = 'o11_password'", []) of
        undefined ->
            set(#{<<"o11_enabled">> => true, <<"o11_user">> => <<"o11_", (string:lowercase(np_util:rand_str(8)))/binary>>,
                  <<"o11_password">> => new_key(), <<"o11_ips">> => []}),
            logger:info("O11 API login created");
        _ -> ok
    end.

set(M) ->
    [np_db:q("INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
             [K, np_util:enc(V)]) || {K, V} <- maps:to_list(M)],
    np_cache:ldel(settings).

ips_of(L) when is_list(L) -> [string:trim(I) || I <- L, is_binary(I), string:trim(I) =/= <<>>];
ips_of(B) when is_binary(B) -> binary:split(B, [<<",">>, <<" ">>, <<"\n">>, <<"\r">>], [global, trim_all]);
ips_of(_) -> [].

%% extra callers of the Trial / Line API (the cluster's servers and the panel itself always may)
xc_ips() -> ips_of(np_db:setting(<<"xc_api_ips">>)).

%% the Admin API / Reseller API (Trial / Line API with the keys of that role) is on
role_on(<<"admin">>) -> np_db:setting(<<"api_admin_enabled">>) =/= false;
role_on(<<"reseller">>) -> np_db:setting(<<"api_reseller_enabled">>) =/= false;
role_on(_) -> false.

xc() -> #{<<"ips">> => xc_ips(), <<"admin_enabled">> => role_on(<<"admin">>), <<"reseller_enabled">> => role_on(<<"reseller">>),
          <<"reseller_base">> => reseller_base()}.

%% the addresses the admin can show to the resellers for the API: the main server's domains, by HTTPS (certificate) and HTTP
bases() ->
    Cf = maps:from_list([{A, S} || #{<<"address">> := A, <<"check_status">> := S} <- np_db:rows("SELECT address, check_status FROM domains WHERE server_id = 1", [])]),
    [#{<<"base">> => Url, <<"address">> => A, <<"cloudflare">> => maps:get(A, Cf, <<>>) =:= <<"cloudflare">>}
     || #{<<"address">> := A, <<"http">> := H, <<"https">> := S} <- np_domains:links(none), Url <- [S, H], is_binary(Url)].

%% API > Reseller API keys > Address shown to resellers: <<>> = the address they sign in with (also when its domain is gone)
reseller_base() ->
    case np_db:setting(<<"reseller_api_base">>) of
        B when is_binary(B), B =/= <<>> -> case lists:any(fun(#{<<"base">> := X}) -> X =:= B end, bases()) of true -> B; false -> <<>> end;
        _ -> <<>>
    end.

reseller_base_of(<<>>) -> <<>>;
reseller_base_of(B) when is_binary(B) ->
    lists:any(fun(#{<<"base">> := X}) -> X =:= B end, bases()) orelse throw(<<"Address shown to resellers: choose one of the main server's domains">>),
    B;
reseller_base_of(_) -> throw(<<"Address shown to resellers: choose one of the main server's domains">>).

%% the XAccel API's configuration, as the file had it
xaapi() ->
    #{<<"enabled">> => np_db:setting(<<"xaapi_enabled">>) =/= false,
      <<"token">> => case np_db:setting(<<"xaapi_token">>) of T when is_binary(T) -> T; _ -> <<>> end,
      <<"ips">> => ips_of(np_db:setting(<<"xaapi_ips">>)),
      <<"write_enabled">> => np_db:setting(<<"xaapi_write_enabled">>) =:= true,
      <<"apply_wait_ms">> => np_util:int(np_db:setting(<<"xaapi_apply_wait_ms">>), 2500)}.

o11() ->
    #{<<"enabled">> => np_db:setting(<<"o11_enabled">>) =/= false,
      <<"user">> => case np_db:setting(<<"o11_user">>) of Us when is_binary(Us) -> Us; _ -> <<>> end,
      <<"password">> => case np_db:setting(<<"o11_password">>) of P when is_binary(P) -> P; _ -> <<>> end,
      <<"ips">> => ips_of(np_db:setting(<<"o11_ips">>))}.

info() ->
    #{<<"xc">> => xc(),
      <<"xaapi">> => xaapi(),
      <<"o11">> => o11(),
      <<"reseller_bases">> => bases(),
      <<"admins">> => np_db:rows("SELECT id, username, enabled, api_key, api_enabled FROM users WHERE role = 'admin' ORDER BY id", []),
      <<"resellers">> => np_db:rows("SELECT id, username, enabled, api_key, api_enabled, api_ips FROM users WHERE role = 'reseller' ORDER BY username", [])}.

%% ---- saving ----------------------------------------------------------------------------------------------------------

save(B, Ip, U) ->
    try
        Xc = maps:get(<<"xc">>, B, #{}),
        Xa = maps:get(<<"xaapi">>, B, #{}),
        Old = xaapi(),
        OldXc = xc(),
        O1 = maps:get(<<"o11">>, B, #{}),
        OldO = o11(),
        OIps = ips(maps:get(<<"ips">>, O1, maps:get(<<"ips">>, OldO)), <<"O11 API">>),
        OUser = login_name(maps:get(<<"user">>, O1, maps:get(<<"user">>, OldO))),
        OPw = key(maps:get(<<"password">>, O1, maps:get(<<"password">>, OldO)), maps:get(<<"password">>, OldO), <<"O11 password">>),
        XcIps = ips(maps:get(<<"ips">>, Xc, xc_ips()), <<"Trial / Line API">>),
        RBase = reseller_base_of(maps:get(<<"reseller_base">>, Xc, maps:get(<<"reseller_base">>, OldXc))),
        XaIps = ips(maps:get(<<"ips">>, Xa, maps:get(<<"ips">>, Old)), <<"XAccel API">>),
        Tok = key(maps:get(<<"token">>, Xa, maps:get(<<"token">>, Old)), maps:get(<<"token">>, Old), <<"XAccel token">>),
        Wait = case maps:get(<<"apply_wait_ms">>, Xa, maps:get(<<"apply_wait_ms">>, Old)) of
                   W when is_integer(W), W >= 0, W =< 60000 -> W;
                   _ -> throw(<<"XAccel API: the wait after a change is 0 to 60000 ms">>)
               end,
        Cur = maps:from_list([{I, R} || R = #{<<"id">> := I} <- maps:get(<<"admins">>, info())]),
        Admins = [admin_change(A, Cur) || A <- maps:get(<<"admins">>, B, [])],
        New = [K || {_, K, _, _} <- Admins, K =/= <<>>],
        length(New) =:= length(lists:usort(New)) orelse throw(<<"Two administrators cannot have the same API key">>),
        [unused(K, Id) || {Id, K, _, _} <- Admins, K =/= <<>>],
        set(#{<<"xc_api_ips">> => XcIps, <<"reseller_api_base">> => RBase,
              <<"api_admin_enabled">> => bool(maps:get(<<"admin_enabled">>, Xc, maps:get(<<"admin_enabled">>, OldXc))),
              <<"api_reseller_enabled">> => bool(maps:get(<<"reseller_enabled">>, Xc, maps:get(<<"reseller_enabled">>, OldXc))),
              <<"xaapi_enabled">> => bool(maps:get(<<"enabled">>, Xa, maps:get(<<"enabled">>, Old))),
              <<"xaapi_token">> => Tok, <<"xaapi_ips">> => XaIps,
              <<"xaapi_write_enabled">> => bool(maps:get(<<"write_enabled">>, Xa, maps:get(<<"write_enabled">>, Old))),
              <<"xaapi_apply_wait_ms">> => Wait,
              <<"o11_enabled">> => bool(maps:get(<<"enabled">>, O1, maps:get(<<"enabled">>, OldO))),
              <<"o11_user">> => OUser, <<"o11_password">> => OPw, <<"o11_ips">> => OIps}),
        [np_db:q("UPDATE users SET api_key = $1, api_enabled = $2 WHERE id = $3 AND role = 'admin'", [K, On, Id]) || {Id, K, On, _} <- Admins],
        Changed = [<<"administrator ", N/binary>> || {_, _, _, N} <- Admins, N =/= <<>>]
                  ++ [<<"XAccel token">> || Tok =/= maps:get(<<"token">>, Old)]
                  ++ [<<"O11 login">> || OUser =/= maps:get(<<"user">>, OldO)] ++ [<<"O11 password">> || OPw =/= maps:get(<<"password">>, OldO)],
        New2 = xc(),
        np_log:act(U, Ip, <<"update_api_keys">>, <<"settings">>, null,
                   #{<<"keys_changed">> => Changed, <<"xc_api_ips">> => length(XcIps), <<"xaapi_ips">> => length(XaIps),
                     <<"admin_api">> => maps:get(<<"admin_enabled">>, New2), <<"reseller_api_base">> => RBase, <<"reseller_api">> => maps:get(<<"reseller_enabled">>, New2),
                     <<"xaapi">> => maps:get(<<"enabled">>, xaapi()), <<"o11">> => maps:get(<<"enabled">>, o11()), <<"o11_ips">> => length(OIps)}),
        {ok, info()}
    catch throw:E -> {error, E}
    end.

%% {Id, Key, On, Name if the key or its state changed else <<>>}
admin_change(#{<<"id">> := Id} = A, Cur) when is_integer(Id) ->
    case maps:get(Id, Cur, undefined) of
        undefined -> throw(<<"Unknown administrator">>);
        #{<<"api_key">> := K0, <<"api_enabled">> := On0, <<"username">> := N} ->
            K = key(maps:get(<<"api_key">>, A, K0), K0, <<"API key of ", N/binary>>),
            On = bool(maps:get(<<"api_enabled">>, A, On0)),
            {Id, K, On, case {K, On} of {K0, On0} -> <<>>; _ -> N end}
    end;
admin_change(_, _) -> throw(<<"Unknown administrator">>).

reseller(Id) ->
    case np_db:row("SELECT api_key, api_enabled, api_ips FROM users WHERE id = $1 AND role = 'reseller'", [Id]) of
        undefined -> {error, <<"Not found">>};
        R -> {ok, R}
    end.

save_reseller(Id, B, Ip, U) ->
    case reseller(Id) of
        {ok, #{<<"api_key">> := K0, <<"api_enabled">> := On0, <<"api_ips">> := W0}} ->
            try
                K = key(maps:get(<<"api_key">>, B, K0), K0, <<"API key">>),
                On = bool(maps:get(<<"api_enabled">>, B, On0)),
                W = ip_list(maps:get(<<"api_ips">>, B, W0)),
                K =:= <<>> orelse unused(K, Id),
                np_db:q("UPDATE users SET api_key = $1, api_enabled = $2, api_ips = $3 WHERE id = $4 AND role = 'reseller'", [K, On, W, Id]),
                np_log:act(U, Ip, <<"update_api_key">>, <<"reseller">>, Id, #{<<"key_changed">> => K =/= K0, <<"api_enabled">> => On, <<"api_ips">> => W}),
                reseller(Id)
            catch throw:E -> {error, E}
            end;
        E -> E
    end.

%% the reseller's own key (My account): seen and replaced by a new random one, its callers limited to its IPs if it
%% wants; only the administrator turns its API off or on
own(U) ->
    {ok, R} = reseller(maps:get(<<"id">>, U)),
    R#{<<"api_on">> => role_on(<<"reseller">>), <<"api_base">> => reseller_base()}.

own_new_key(U, Ip) ->
    Id = maps:get(<<"id">>, U),
    np_db:q("UPDATE users SET api_key = $1 WHERE id = $2 AND role = 'reseller'", [new_key(), Id]),
    np_log:act(U, Ip, <<"new_api_key">>, <<"reseller">>, Id, #{}),
    own(U).

own_ips(U, B, Ip) ->
    Id = maps:get(<<"id">>, U),
    try
        W = ip_list(maps:get(<<"api_ips">>, B, <<>>)),
        np_db:q("UPDATE users SET api_ips = $1 WHERE id = $2 AND role = 'reseller'", [W, Id]),
        np_log:act(U, Ip, <<"update_api_ips">>, <<"reseller">>, Id, #{<<"api_ips">> => W}),
        {ok, own(U)}
    catch throw:E -> {error, E}
    end.

%% IPs or ranges (CIDR), kept one per comma; empty = any IP
ip_list(B) when is_binary(B) ->
    L = binary:split(B, [<<",">>, <<" ">>, <<"\n">>, <<"\r">>, <<";">>], [global, trim_all]),
    length(L) =< 50 orelse throw(<<"Allowed IPs: 50 at most">>),
    [ok = ip_ok(X) || X <- L],
    iolist_to_binary(lists:join(<<",">>, lists:usort(L)));
ip_list(_) -> throw(<<"Allowed IPs: invalid">>).

ip_ok(X) ->
    {A, Bits} = case binary:split(X, <<"/">>) of [N, M] -> {N, M}; [N] -> {N, none} end,
    case inet:parse_address(binary_to_list(A)) of
        {ok, T} ->
            Max = case tuple_size(T) of 4 -> 32; _ -> 128 end,
            case Bits of
                none -> ok;
                _ -> case string:to_integer(Bits) of {I, <<>>} when I >= 0, I =< Max -> ok; _ -> throw(<<"Allowed IPs: ", X/binary, " is not an IP or a range">>) end
            end;
        _ -> throw(<<"Allowed IPs: ", X/binary, " is not an IP or a range">>)
    end.

%% a key stays as it is or becomes a new valid one; it is never emptied (turn it off instead)
key(K, K, _) -> K;
key(K, _, What) when is_binary(K) ->
    case re:run(K, "^[A-Za-z0-9_-]{24,128}$") of
        nomatch -> throw(<<What/binary, ": 24 to 128 letters, digits, - or _ (turn the API off instead of emptying it)">>);
        _ -> K
    end;
key(_, _, What) -> throw(<<What/binary, ": invalid">>).

login_name(U) when is_binary(U) ->
    case re:run(U, "^[A-Za-z0-9_.@-]{3,64}$") of
        nomatch -> throw(<<"O11 login: 3 to 64 letters, digits, . @ - or _">>);
        _ -> U
    end;
login_name(_) -> throw(<<"O11 login: invalid">>).

unused(K, Id) ->
    np_db:val("SELECT 1 FROM users WHERE api_key = $1 AND id <> $2", [K, Id]) =:= undefined
        orelse throw(<<"This API key is already used by another account">>).

ips(L, What) when is_list(L) ->
    Ips = lists:usort(ips_of(L)),
    [throw(<<What/binary, ": ", I/binary, " is not an IP address">>) || I <- Ips, inet:parse_address(binary_to_list(I)) =:= {error, einval}],
    Ips;
ips(_, What) -> throw(<<What/binary, ": the IPs are a list">>).

bool(true) -> true;
bool(false) -> false;
bool(_) -> throw(<<"On / off is true or false">>).
