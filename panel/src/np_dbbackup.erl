-module(np_dbbackup).
-behaviour(gen_server).
%% Scheduled backups of the panel database on the panel server (pg_dump custom format), 1 to 24 a day, kept N days; manual
%% backup, download and restore from the Backups page. Modules: a copy before each install / update (nexpanel-...-mod-ID.dump).
-export([start_link/0, list/0, create/0, create/1, delete/1, file/1, restore/1, toc/1, hours/0]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

-define(DIR, "/var/lib/nexpanel/backups").

start_link() -> gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

list() ->
    {ok, Fs} = case file:list_dir(?DIR) of {ok, L} -> {ok, L}; _ -> {ok, []} end,
    lists:reverse(lists:sort([#{name => list_to_binary(F), size => filelib:file_size(filename:join(?DIR, F))} || F <- Fs, valid(F)])).

create() -> gen_server:call(?MODULE, create, 1800000).
create(Tag) -> gen_server:call(?MODULE, {create, Tag}, 1800000).
restore(Name) -> gen_server:call(?MODULE, {restore, Name}, 3600000).

delete(Name) ->
    case file(Name) of
        {ok, P} -> file:delete(P);
        E -> E
    end.

file(Name) ->
    F = binary_to_list(Name),
    case valid(F) andalso filelib:is_regular(filename:join(?DIR, F)) of
        true -> {ok, filename:join(?DIR, F)};
        false -> {error, <<"No such backup">>}
    end.

%% what a copy contains (pg_restore -l), <<>> if it cannot be read
toc(Name) ->
    case file(Name) of
        {ok, P} -> case run("/usr/bin/pg_restore", ["-l", P], []) of {0, T} -> T; _ -> <<>> end;
        _ -> <<>>
    end.

valid(F) -> re:run(F, "^nexpanel-[0-9]{8}-[0-9]{6}(-mod-[a-z][a-z0-9_]{1,39})?\\.dump$") =/= nomatch.

init([]) ->
    filelib:ensure_dir(?DIR ++ "/"),
    file:change_mode(?DIR, 8#700),
    erlang:send_after(60000, self(), tick),
    {ok, #{last => newest_slot()}}.

%% N backups a day spread evenly from the first hour (4 a day from 04:00: 04:00, 10:00, 16:00, 22:00)
hours() ->
    X = np_util:si(<<"backup_per_day">>, 1),
    N = hd([D || D <- [24, 12, 8, 6, 4, 3, 2, 1], D =< max(1, X)]),
    F = np_util:si(<<"backup_hour">>, 4),
    lists:sort([(F + I * (24 div N)) rem 24 || I <- lists:seq(0, N - 1)]).

%% the hour of the newest backup: a panel restart within that hour does not make another one
newest_slot() ->
    case list() of
        [#{name := <<"nexpanel-", Y:4/binary, Mo:2/binary, D:2/binary, "-", H:2/binary, _/binary>>} | _] ->
            {binary_to_integer(Y), binary_to_integer(Mo), binary_to_integer(D), binary_to_integer(H)};
        _ -> none
    end.

handle_call(create, _, S) -> {reply, dump(""), S};
handle_call({create, Tag}, _, S) -> {reply, dump("-" ++ binary_to_list(Tag)), S};
handle_call({restore, Name}, _, S) ->
    R = case file(Name) of
            {ok, P} -> restore_file(P);
            E -> E
        end,
    {reply, R, S}.

%% the extensions belong to the database superuser (made by the installer and already there): the panel user may not drop them
restore_file(P) ->
    case run("/usr/bin/pg_restore", ["-l", P], []) of
        {0, Toc} ->
            L = P ++ ".list",
            ok = file:write_file(L, [[X, "\n"] || X <- binary:split(Toc, <<"\n">>, [global]),
                                                  re:run(X, "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT - EXTENSION) ") =:= nomatch]),
            R = pg("/usr/bin/pg_restore", ["--clean", "--if-exists", "--no-owner", "--single-transaction", "-L", L, P]),
            file:delete(L),
            case R of
                {0, _} -> ok;
                {_, Out} -> {error, iolist_to_binary(["Restore failed: ", binary:part(Out, 0, min(400, byte_size(Out)))])}
            end;
        {_, Out} -> {error, iolist_to_binary(["Restore failed: unreadable backup ", binary:part(Out, 0, min(200, byte_size(Out)))])}
    end.

handle_cast(_, S) -> {noreply, S}.

%% at each chosen hour of the day (server time), then old backups are removed
handle_info(tick, S = #{last := Last}) ->
    erlang:send_after(60000, self(), tick),
    {{Y, M, D}, {H, _, _}} = calendar:local_time(),
    Slot = {Y, M, D, H},
    case Slot =/= Last andalso lists:member(H, hours()) of
        true ->
            case dump("") of
                {ok, _} -> ok;
                {error, E} -> logger:error("scheduled backup failed: ~s", [E])
            end,
            prune(),
            {noreply, S#{last := Slot}};
        false -> {noreply, S}
    end;
handle_info(_, S) -> {noreply, S}.

dump(Tag) ->
    {{Y, M, D}, {H, Mi, Se}} = calendar:local_time(),
    Name = lists:flatten(io_lib:format("nexpanel-~4..0B~2..0B~2..0B-~2..0B~2..0B~2..0B~s.dump", [Y, M, D, H, Mi, Se, Tag])),
    Tmp = filename:join(?DIR, Name ++ ".part"),
    case pg("/usr/bin/pg_dump", ["-Fc", "--exclude-table-data=sync_log", "-f", Tmp]) of
        {0, _} -> ok = file:change_mode(Tmp, 8#600), ok = file:rename(Tmp, filename:join(?DIR, Name)), {ok, list_to_binary(Name)};
        {_, Out} -> file:delete(Tmp), {error, iolist_to_binary(["Backup failed: ", binary:part(Out, 0, min(400, byte_size(Out)))])}
    end.

prune() ->
    Keep = max(1, np_util:si(<<"backup_keep_days">>, 7)),
    Old = erlang:system_time(second) - Keep * 86400,
    [file:delete(filename:join(?DIR, binary_to_list(N))) || #{name := N} <- list(),
     filelib:last_modified(filename:join(?DIR, binary_to_list(N))) =/= 0,
     calendar:datetime_to_gregorian_seconds(hd(calendar:local_time_to_universal_time_dst(filelib:last_modified(filename:join(?DIR, binary_to_list(N))))))
         - 62167219200 < Old].

pg(Exe, Args) ->
    E = fun np_util:env/1,
    run(Exe, ["-h", E("NP_DB_HOST"), "-p", E("NP_DB_PORT"), "-U", E("NP_DB_USER"), "-d", E("NP_DB_NAME") | Args], [stderr_to_stdout]).

run(Exe, Args, Opts) ->
    P = open_port({spawn_executable, Exe}, [{args, Args}, {env, [{"PGPASSWORD", np_util:env("NP_DB_PASS")}]}, exit_status, binary | Opts]),
    wait(P, []).

wait(P, Acc) ->
    receive
        {P, {data, D}} -> wait(P, [D | Acc]);
        {P, {exit_status, St}} -> {St, iolist_to_binary(lists:reverse(Acc))}
    after 3600000 -> catch port_close(P), {timeout, <<"timeout">>}
    end.
