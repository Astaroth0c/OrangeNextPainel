-module(np_backup).
-behaviour(gen_server).
%% An XC_VM / XUI.one backup sent from the browser, opened in a private MariaDB (socket only, no network, started on demand)
%% so np_import reads it exactly like a live panel database. Stopped and wiped when closed, replaced or idle for 3 hours.
-export([start_link/0, state/0, upload/3, open/0, close/0, source/0, client/0, sock/0, tmp/1]).
-export([init/1, handle_call/3, handle_cast/2, handle_info/2]).

-define(DIR, "/var/lib/nexpanel/importdb").
-define(BASE, "/opt/nexpanel/mariadb").
-define(IDLE, 3 * 3600).
%% only the tables the import reads are restored (logs and stats of the old panel are skipped)
-define(TABLES, "streams,streams_categories,streams_options,streams_arguments,streams_servers,streams_series,streams_episodes,"
                "bouquets,users,users_groups,users_packages,lines,mag_devices,enigma2_devices,source_proxies,epg,providers,servers,proxy_relays,proxy_regions,settings,"
                "watch_folders,watch_categories").

start_link() -> gen_server:start_link({local, ?MODULE}, ?MODULE, [], []).

state() -> gen_server:call(?MODULE, state).
upload(Offset, Name, Data) -> gen_server:call(?MODULE, {upload, Offset, Name, Data}, 60000).
open() -> gen_server:call(?MODULE, open).
close() -> gen_server:call(?MODULE, close, 60000).
source() -> gen_server:call(?MODULE, source).

client() -> ?BASE "/bin/mariadb".
sock() -> ?DIR "/mysqld.sock".
tmp(P) -> ?DIR "/" ++ P ++ integer_to_list(erlang:unique_integer([positive])).
upfile() -> ?DIR "/backup.upload".

init([]) ->
    process_flag(trap_exit, true),
    wipe(),
    erlang:send_after(600000, self(), tick),
    {ok, #{state => idle}}.

handle_call(state, _, S) -> {reply, public(S), S};

handle_call({upload, _, _, _}, _, S = #{state := restoring}) -> {reply, {error, <<"A backup is being opened, wait for it to finish">>}, S};
handle_call({upload, _, _, _}, _, S = #{user := _}) -> {reply, {error, <<"An import from the open backup is running">>}, S};
handle_call({upload, 0, Name, Data}, _, _) ->
    wipe(),
    ok = filelib:ensure_dir(upfile()),
    ok = file:write_file(upfile(), Data),
    {reply, {ok, byte_size(Data)}, #{state => uploading, name => Name, size => byte_size(Data), last => now_s()}};
handle_call({upload, Off, _, Data}, _, S = #{state := uploading, size := Size}) when Off =:= Size ->
    ok = file:write_file(upfile(), Data, [append]),
    N = Size + byte_size(Data),
    {reply, {ok, N}, S#{size := N, last := now_s()}};
handle_call({upload, _, _, _}, _, S = #{state := uploading}) -> {reply, {error, offset}, S};
handle_call({upload, _, _, _}, _, S) -> {reply, {error, <<"Send the file again from the start">>}, S};

handle_call(open, _, S = #{state := uploading, size := Size}) when Size > 0 ->
    Me = self(),
    W = spawn_link(fun() -> Me ! {restored, self(), restore()} end),
    {reply, ok, S#{state := restoring, started => now_s(), worker => W}};
handle_call(open, _, S) -> {reply, {error, <<"Send a backup file first">>}, S};

handle_call(close, _, S = #{user := _}) -> {reply, {error, <<"An import from this backup is running">>}, S};
handle_call(close, _, S) ->
    case S of #{worker := W} -> unlink(W), exit(W, kill); _ -> ok end,
    wipe(),
    {reply, ok, #{state => idle}};

handle_call(source, {Pid, _}, S = #{state := ready, db := Db, ident := I, name := N}) ->
    erlang:monitor(process, Pid),
    {reply, {ok, Db, I, N}, S#{user => Pid, last := now_s()}};
handle_call(source, _, S) -> {reply, {error, <<"Open a backup file first">>}, S}.

handle_cast(_, S) -> {noreply, S}.

handle_info({restored, W, R}, S = #{worker := W}) ->
    S1 = maps:remove(worker, S),
    case R of
        {ok, Db, Ident, Info} -> {noreply, S1#{state := ready, db => Db, ident => Ident, info => Info, last := now_s()}};
        {error, E} -> wipe(), {noreply, S1#{state := failed, error => E}}
    end;
handle_info({'EXIT', W, Why}, S = #{worker := W}) when Why =/= normal ->
    logger:error("backup restore crashed: ~p", [Why]),
    wipe(),
    {noreply, (maps:remove(worker, S))#{state := failed, error => <<"The backup could not be opened (see the panel log)">>}};
handle_info({'DOWN', _, process, Pid, _}, S = #{user := Pid}) ->
    {noreply, (maps:remove(user, S))#{last => now_s()}};
handle_info(tick, S) ->
    erlang:send_after(600000, self(), tick),
    Idle = maps:get(state, S) =/= restoring andalso not maps:is_key(user, S) andalso now_s() - maps:get(last, S, now_s()) > ?IDLE,
    case Idle of
        true -> wipe(), {noreply, #{state => idle}};
        false -> {noreply, S}
    end;
handle_info(_, S) -> {noreply, S}.

public(S) ->
    M = maps:with([state, name, size, error, info, db], S),
    case S of
        #{state := restoring, started := T} -> M#{elapsed => now_s() - T};
        _ -> M
    end.

now_s() -> erlang:system_time(second).

%% ---------- private MariaDB ----------
restore() ->
    D = ?DIR,
    maybe
        true ?= filelib:is_regular(?BASE "/bin/mariadbd") orelse {error, <<"The backup reader is not installed on this panel server (redeploy the panel)">>},
        ok ?= kind(head()),
        ok ?= run(["rm -rf ", D, "/data && ", ?BASE, "/scripts/mariadb-install-db --no-defaults --basedir=", ?BASE, " --datadir=", D,
                   "/data --auth-root-authentication-method=normal --skip-test-db --skip-name-resolve >", D, "/install.log 2>&1"],
                  <<"The backup reader could not be prepared (see install.log in /var/lib/nexpanel/importdb)">>),
        ok ?= run([?BASE, "/bin/mariadbd --no-defaults --basedir=", ?BASE, " --datadir=", D, "/data --socket=", sock(), " --pid-file=", D,
                   "/mysqld.pid --log-error=", D, "/mysqld.log --skip-networking --skip-grant-tables --skip-log-bin --character-set-server=utf8mb4 "
                   "--innodb-buffer-pool-size=2G --innodb-log-file-size=512M --innodb-flush-log-at-trx-commit=0 --innodb-doublewrite=0 "
                   "--max-allowed-packet=1G </dev/null >/dev/null 2>&1 &"], <<"The backup reader did not start">>),
        ok ?= wait_ping(90),
        Db = dump_db(),
        ok ?= run([client(), " --no-defaults --socket=", sock(), " -uroot -e 'CREATE DATABASE IF NOT EXISTS `", Db, "`'"],
                  <<"The backup reader did not accept the restore">>),
        _ = sh(["gzip -dcf ", upfile(), " | awk -v T=", ?TABLES, " -v F=", D, "/tables.txt ", q(filter()), " | ", client(), " --no-defaults --socket=", sock(),
                " -uroot --force --max-allowed-packet=1G --default-character-set=utf8mb4 ", Db, " 2>&1 >/dev/null | tail -c 20000 >", D, "/restore.err"]),
        file:delete(upfile()),
        {ok, _, _, _} ?= said(found(np_import:inspect_local()))
    end.

%% no panel tables: what the file holds instead (its tables, written by filter())
found({error, _}) ->
    Ts = [T || T <- binary:split(case file:read_file(?DIR "/tables.txt") of {ok, B} -> B; _ -> <<>> end, <<"\n">>, [global, trim_all])],
    case {Ts, lists:member(<<"reg_users">>, Ts) andalso lists:member(<<"stream_categories">>, Ts)} of
        {[], _} -> {error, <<"This file holds no table (CREATE TABLE): send a full SQL backup of the XC_VM / XUI.one database">>};
        {_, true} -> {error, <<"This is an Xtream Codes backup (reg_users, stream_categories): only XC_VM and XUI.one backups are imported">>};
        _ ->
            {Some, More} = lists:split(min(8, length(Ts)), lists:usort(Ts)),
            {error, iolist_to_binary(["This is not an XC_VM / XUI.one database backup (no streams, streams_categories and lines tables; it holds ",
                                      lists:join(", ", Some), case More of [] -> ""; _ -> [" and ", integer_to_binary(length(More)), " more"] end, ")"])}
    end;
found(R) -> R.

%% what the file is when it is not an SQL dump (GitHub #12: a NexPanel backup sent here): said, not "not a database"
kind(<<"PGDMP", _/binary>>) ->
    {error, <<"This is a NexPanel backup (Backups page): restore it from Backups > Upload a backup, not here">>};
kind(<<"SQLite format 3", 0, _/binary>>) -> {error, <<"This is an SQLite database, not an XC_VM / XUI.one (MySQL) backup">>};
kind(<<"PK", 3, 4, _/binary>>) -> {error, <<"This is a ZIP archive: extract the .sql file inside and send that one">>};
kind(<<16#FD, "7zXZ", _/binary>>) -> archive();
kind(<<"BZh", _/binary>>) -> archive();
kind(<<"7z", 16#BC, 16#AF, _/binary>>) -> archive();
kind(<<"Rar!", _/binary>>) -> archive();
kind(<<16#28, 16#B5, 16#2F, 16#FD, _/binary>>) -> archive();
kind(<<_:257/binary, "ustar", _/binary>>) -> {error, <<"This is a TAR archive: extract the .sql file inside and send that one">>};
kind(_) -> ok.

%% the first bytes of what was sent, uncompressed (the page gzips a file before sending it)
head() ->
    {ok, F} = file:open(upfile(), [read, binary, raw]),
    D = case file:read(F, 65536) of {ok, B} -> B; _ -> <<>> end,
    file:close(F),
    case D of
        <<31, 139, _/binary>> ->
            Z = zlib:open(),
            try
                zlib:inflateInit(Z, 31),
                iolist_to_binary(element(2, zlib:safeInflate(Z, D)))
            catch _:_ -> <<>>
            after zlib:close(Z)
            end;
        _ -> D
    end.

archive() -> {error, <<"This is a compressed archive (xz, bz2, 7z, rar or zstd): extract the .sql file inside and send that one (.sql or .sql.gz)">>}.

%% no panel tables in what was restored: what the reader refused first, if it refused something
said({error, E}) ->
    case [L || L <- binary:split(case file:read_file(?DIR "/restore.err") of {ok, B} -> B; _ -> <<>> end, <<"\n">>, [global]),
               binary:match(L, <<"ERROR">>) =/= nomatch] of
        [L | _] -> {error, iolist_to_binary([E, " (the reader said: ", binary:part(L, 0, min(200, byte_size(L))), ")"])};
        [] -> {error, E}
    end;
said(R) -> R.

%% restored under its original name ("-- ... Database: xc_vm" in the dump header) so refs match an SSH import of the same panel
dump_db() ->
    Head = os:cmd("gzip -dcf " ++ upfile() ++ " 2>/dev/null | head -c 8192"),
    case re:run(Head, "^-- Host: .*Database: ([A-Za-z0-9_]+)", [multiline, {capture, all_but_first, list}]) of
        {match, [N]} -> N;
        nomatch -> "src"
    end.

run(Cmd, Err) -> case sh(Cmd) of 0 -> ok; _ -> {error, Err} end.

%% keep the statements of the needed tables only; everything else (SET, comments, views, triggers) goes through.
%% Like XC_VM's restore (tools migration), USE and CREATE DATABASE are left out: whatever database the dump names
%% (--databases, --all-databases), it is restored into ours; the MySQL system databases of an --all-databases dump are
%% skipped (their tables would replace the reader's own). The name of each table of the file goes to F
filter() ->
    ~"""
    function tn(s,   t) {
      if (!match(s, /`[^`]*`(\.`[^`]*`)?/)) return ""
      t = substr(s, RSTART, RLENGTH); sub(/^`[^`]*`\./, "", t); return substr(t, 2, length(t) - 2)
    }
    BEGIN { n = split(T, a, ","); for (i = 1; i <= n; i++) w[a[i]] = 1
            split("mysql,sys,performance_schema,information_schema", b, ","); for (i in b) sysdb[b[i]] = 1 }
    c { if (k) print; if ($0 ~ /;[ \t\r]*$/) c = 0; next }
    toupper($0) ~ /^[ \t]*USE[ \t]/ { sys = (tn($0) in sysdb); next }
    toupper($0) ~ /^[ \t]*CREATE[ \t]+DATABASE/ { next }
    sys { next }
    /^(CREATE TABLE( IF NOT EXISTS)?|INSERT( IGNORE)? INTO|REPLACE INTO) `/ {
      t = tn($0); if ($0 ~ /^CREATE/) print t > F
      k = (t in w); if (k) print; if ($0 !~ /;[ \t\r]*$/) c = 1; next
    }
    /^(DROP TABLE IF EXISTS|LOCK TABLES|\/\*!40000 ALTER TABLE) `/ { if (tn($0) in w) print; next }
    { print }
    """.

wait_ping(0) -> {error, <<"The backup reader did not start (see /var/lib/nexpanel/importdb/mysqld.log)">>};
wait_ping(N) ->
    case sh([?BASE, "/bin/mariadb-admin --no-defaults --socket=", sock(), " ping >/dev/null 2>&1"]) of
        0 -> ok;
        _ -> timer:sleep(1000), wait_ping(N - 1)
    end.

%% stop our mariadbd (only if the pid really is ours), delete its data and the uploaded file
wipe() ->
    sh(["P=$(cat ", ?DIR, "/mysqld.pid 2>/dev/null); if [ -n \"$P\" ] && grep -q importdb /proc/$P/cmdline 2>/dev/null; then kill $P; "
        "for i in $(seq 60); do kill -0 $P 2>/dev/null || break; sleep 0.5; done; kill -9 $P 2>/dev/null; fi; "
        "rm -rf ", ?DIR, "/data ", ?DIR, "/mysqld.pid ", ?DIR, "/restore.err ", ?DIR, "/tables.txt ", upfile(), "; mkdir -p ", ?DIR]),
    ok.

sh(Cmd) ->
    P = open_port({spawn_executable, "/bin/sh"}, [{args, ["-c", iolist_to_binary(Cmd)]}, exit_status, binary, stderr_to_stdout]),
    sh_wait(P).
sh_wait(P) ->
    receive
        {P, {data, _}} -> sh_wait(P);
        {P, {exit_status, S}} -> S
    after 3600000 -> catch port_close(P), timeout
    end.

q(S) -> ["'", binary:replace(S, <<"'">>, <<"'\\''">>, [global]), "'"].
