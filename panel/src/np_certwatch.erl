-module(np_certwatch).
-behaviour(gen_server).
-include_lib("public_key/include/public_key.hrl").
-export([start_link/0, check/0, expiry/1, cmd/1]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

%% The main server's certificates (np-cert.sh, Let's Encrypt): the server's own and those of its domains (Edit server >
%% Domains & IPs). Every 6 h the panel reads their real expiry dates (shown in the panel) and renews them itself 30 days
%% ahead, on top of the daily nexpanel-cert.timer, so a missing or stopped timer never lets one expire. Load balancers
%% renew theirs in their engine, also 30 days ahead.
-define(CERT, "/etc/nexpanel/tls/cert.pem").
-define(DIR, "/etc/nexpanel/tls/domains").
-define(EVERY, 6 * 3600 * 1000).
-define(AHEAD, 30 * 86400).

start_link() -> gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

check() -> gen_server:cast(?MODULE, check).

%% np-cert.sh as root (the sudoers file allows this one script only) -> {ExitCode, Output}
cmd(Args) ->
    P = open_port({spawn_executable, "/usr/bin/sudo"}, [{args, ["-n", "/usr/local/sbin/np-cert.sh" | Args]}, exit_status, stderr_to_stdout, binary]),
    out(P, <<>>).

init([]) ->
    erlang:send_after(180000, self(), tick),
    {ok, #{}}.

handle_call(_, _, S) -> {reply, ok, S}.

handle_cast(check, S) -> catch run(), {noreply, S};
handle_cast(_, S) -> {noreply, S}.

handle_info(tick, S) ->
    erlang:send_after(?EVERY, self(), tick),
    case catch run() of
        ok -> ok;
        E -> logger:warning("np_certwatch: ~p", [E])
    end,
    {noreply, S};
handle_info(_, S) -> {noreply, S}.

%% the certificates to watch: {Key, File, Status, Expiry in the database}
certs() ->
    [{main, ?CERT, St, Db} || #{<<"ssl_status">> := St = <<"active">>, <<"exp">> := Db}
        <- np_db:rows("SELECT ssl_status, extract(epoch FROM ssl_expires)::bigint AS exp FROM servers WHERE id = 1", [])]
    ++ [{{domain, Id, H}, filename:join([?DIR, binary_to_list(H), "cert.pem"]), St, Db}
        || #{<<"id">> := Id, <<"address">> := A, <<"ssl_status">> := St, <<"exp">> := Db}
               <- np_db:rows("SELECT id, address, ssl_status, extract(epoch FROM ssl_expires)::bigint AS exp FROM domains "
                             "WHERE server_id = 1 AND ssl_status NOT IN ('', 'issuing')", []),
           H <- [np_domains:host(A)]].

run() ->
    Now = erlang:system_time(second),
    Live = [{K, F, sync(K, St, Exp, Db)} || {K, F, St, Db} <- certs(), {ok, Exp} <- [expiry(F)]],
    case [K || {K, _, Exp} <- Live, Exp - Now < ?AHEAD] of
        [] -> ok;
        _ -> renew(Live)
    end.

%% the database follows the real file (a certificate on disk is active, like the load balancers' engine does)
sync(_, <<"active">>, Exp, Exp) -> Exp;
sync(K, _, Exp, _) -> store(K, Exp), Exp.

store(main, Exp) ->
    np_db:q("UPDATE servers SET ssl_expires = to_timestamp($1) WHERE id = 1", [Exp]),
    np_cluster:invalidate();
store({domain, Id, _}, Exp) ->
    np_db:q("UPDATE domains SET ssl_status = 'active', ssl_expires = to_timestamp($2) WHERE id = $1 AND ssl_status <> 'issuing'", [Id, Exp]).

name(main) -> <<"server certificate">>;
name({domain, _, H}) -> <<"certificate of ", H/binary>>.

%% one renewal run renews every certificate that is due
renew(Live) ->
    {Code, Out} = cmd(["renew"]),
    Now = erlang:system_time(second),
    [case expiry(F) of
         {ok, New} when New > Old ->
             store(K, New),
             logger:notice("np_certwatch: ~s renewed, valid until ~s", [name(K), calendar:system_time_to_rfc3339(New)]);
         _ when Old - Now < ?AHEAD ->
             logger:warning("np_certwatch: ~s not renewed yet (exit ~p): ~s", [name(K), Code, binary:part(Out, 0, min(400, byte_size(Out)))]);
         _ -> ok
     end || {K, F, Old} <- Live],
    ok.

out(P, Acc) ->
    receive
        {P, {data, D}} -> out(P, <<Acc/binary, D/binary>>);
        {P, {exit_status, C}} -> {C, Acc}
    after 300000 -> catch port_close(P), {timeout, Acc}
    end.

%% notAfter of the first certificate in a PEM file, in Unix seconds
expiry(F) ->
    try
        {ok, B} = file:read_file(F),
        [{'Certificate', Der, _} | _] = public_key:pem_decode(B),
        #'OTPCertificate'{tbsCertificate = #'OTPTBSCertificate'{validity = #'Validity'{notAfter = NA}}} = public_key:pkix_decode_cert(Der, otp),
        {ok, pubkey_cert:time_str_2_gregorian_sec(NA) - 62167219200}
    catch _:_ -> error
    end.
