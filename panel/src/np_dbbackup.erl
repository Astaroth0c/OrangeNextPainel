-module(np_dbbackup).
-behaviour(gen_server).
%% Daily backups of the panel database on the panel server (pg_dump custom format), kept N days; manual backup,
%% download and restore from the Backups page.
-export([start_link/0, list/0, create/0, delete/1, file/1, restore/1]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

-define(DIR, "/var/lib/nexpanel/backups").

start_link() -> gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

list() ->
    {ok, Fs} = case file:list_dir(?DIR) of {ok, L} -> {ok, L}; _ -> {ok, []} end,
    lists:reverse(lists:sort([#{name => list_to_binary(F), size => filelib:file_size(filename:join(?DIR, F))} || F <- Fs, valid(F)])).

create() -> gen_server:call(?MODULE, create, 1800000).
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

valid(F) -> re:run(F, "^nexpanel-[0-9]{8}-[0-9]{6}\\.dump$") =/= nomatch.

init([]) ->
    filelib:ensure_dir(?DIR ++ "/"),
    file:change_mode(?DIR, 8#700),
    erlang:send_after(60000, self(), tick),
    {ok, #{last => <<>>}}.

handle_call(create, _, S) -> {reply, dump(), S};
handle_call({restore, Name}, _, S) ->
    R = case file(Name) of
            {ok, P} ->
                case pg("/usr/bin/pg_restore", ["--clean", "--if-exists", "--no-owner", "--single-transaction", P]) of
                    {0, _} -> ok;
                    {_, Out} -> {error, iolist_to_binary(["Restore failed: ", binary:part(Out, 0, min(400, byte_size(Out)))])}
                end;
            E -> E
        end,
    {reply, R, S}.

handle_cast(_, S) -> {noreply, S}.

%% once a day at the chosen hour (server time), then old backups are removed
handle_info(tick, S = #{last := Last}) ->
    erlang:send_after(60000, self(), tick),
    {{Y, M, D}, {H, _, _}} = calendar:local_time(),
    Day = iolist_to_binary(io_lib:format("~4..0B~2..0B~2..0B", [Y, M, D])),
    case H =:= np_util:si(<<"backup_hour">>, 4) andalso Day =/= Last of
        true ->
            case dump() of
                {ok, _} -> ok;
                {error, E} -> logger:error("daily backup failed: ~s", [E])
            end,
            prune(),
            {noreply, S#{last := Day}};
        false -> {noreply, S}
    end;
handle_info(_, S) -> {noreply, S}.

dump() ->
    {{Y, M, D}, {H, Mi, Se}} = calendar:local_time(),
    Name = lists:flatten(io_lib:format("nexpanel-~4..0B~2..0B~2..0B-~2..0B~2..0B~2..0B.dump", [Y, M, D, H, Mi, Se])),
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
    P = open_port({spawn_executable, Exe},
                  [{args, ["-h", E("NP_DB_HOST"), "-p", E("NP_DB_PORT"), "-U", E("NP_DB_USER"), "-d", E("NP_DB_NAME") | Args]},
                   {env, [{"PGPASSWORD", E("NP_DB_PASS")}]}, exit_status, stderr_to_stdout, binary]),
    wait(P, []).

wait(P, Acc) ->
    receive
        {P, {data, D}} -> wait(P, [D | Acc]);
        {P, {exit_status, St}} -> {St, iolist_to_binary(lists:reverse(Acc))}
    after 3600000 -> catch port_close(P), {timeout, <<"timeout">>}
    end.
