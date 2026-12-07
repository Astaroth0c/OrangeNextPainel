-module(np_moddeps).
%% The libraries a module needs, installed with it once the admin has read them in the safety check: Python
%% (requirements.txt, in its own .venv), Node.js (package.json, in its own node_modules) and system packages (module.json
%% "requires": {"packages": [...]}, apt, as root through np-modpkg.sh). What these need (python3-venv, npm, the program's
%% interpreter) is added by itself. A library that fails does not stop the install: the module row says it, and
%% "Install again" retries.
-export([plan/2, add/2, install/3, env/1, exe/2]).

-define(TIMEOUT, 1200000).
-define(HELPER, "/usr/local/sbin/np-modpkg.sh").
-define(MAX_PKG, 30).
-define(RUNTIMES, [{<<"node">>, <<"nodejs">>}, {<<"nodejs">>, <<"nodejs">>}, {<<"python3">>, <<"python3">>}, {<<"python">>, <<"python-is-python3">>},
                   {<<"php">>, <<"php-cli">>}, {<<"ruby">>, <<"ruby">>}, {<<"perl">>, <<"perl">>}]).
%% packages that would change the network, the firewall or the boot of the server (np-modpkg.sh refuses them too)
-define(DENY, "^(firewalld|network-manager|ifupdown2?|resolvconf|openresolv|connman|netplan\\.io|cloud-init|grub.*|shim.*|linux-(image|headers|generic|modules).*)$").

%% ---------------------------------------------------------------- what the module needs (safety check)

plan(Root0, Mf) ->
    Root = str(Root0),
    Py = python(Root),
    Node = npm(Root),
    #{<<"python">> => Py, <<"node">> => Node, <<"system">> => system(Mf, Py, Node)}.

python(Root) ->
    case [F || F <- ["requirements.txt", "server/requirements.txt"], filelib:is_regular(filename:join(Root, F))] of
        [] -> null;
        [F | _] ->
            {ok, B} = file:read_file(filename:join(Root, F)),
            L = [clip(X, 200) || X0 <- binary:split(B, [<<"\n">>, <<"\r">>], [global]), X <- [trim(nocomment(X0))], X =/= <<>>],
            case L of
                [] -> null;
                _ -> #{<<"file">> => list_to_binary(F), <<"packages">> => lists:sublist(L, 200),
                       <<"outside">> => [X || X <- L, re:run(X, "^(-i|--index-url|--extra-index-url|-f|--find-links|--trusted-host|-e|--editable)\\b|://|^git\\+|^\\.|^/") =/= nomatch]}
            end
    end.

nocomment(L) -> case re:run(L, "(^|\\s)#", [{capture, first, index}]) of {match, [{P, _}]} -> binary:part(L, 0, P); nomatch -> L end.

npm(Root) ->
    case [{F, D} || F <- ["package.json", "server/package.json"], P <- [filename:join(Root, F)], filelib:is_regular(P), D <- [node_deps(F, P)], map_size(D) > 0] of
        [] -> null;
        [{F, D} | _] ->
            Pk = [<<(clip(N, 100))/binary, "@", (clip(spec(V), 100))/binary>> || {N, V} <- lists:sort(maps:to_list(D))],
            #{<<"file">> => list_to_binary(F), <<"packages">> => lists:sublist(Pk, 300),
              <<"lock">> => lists:any(fun(Lk) -> filelib:is_regular(filename:join([Root, filename:dirname(F), Lk])) end, ["package-lock.json", "npm-shrinkwrap.json"]),
              <<"outside">> => [P || {N, V} <- lists:sort(maps:to_list(D)), outside_npm(spec(V)), P <- [<<N/binary, "@", (spec(V))/binary>>]]}
    end.

node_deps(F, P) ->
    {ok, B} = file:read_file(P),
    case catch json:decode(B) of
        #{} = M -> case maps:get(<<"dependencies">>, M, #{}) of D when is_map(D) -> D; _ -> #{} end;
        _ -> throw(<<(list_to_binary(F))/binary, " is not valid JSON">>)
    end.

spec(V) when is_binary(V) -> V;
spec(_) -> <<"*">>.

outside_npm(<<"npm:", _/binary>>) -> false;
outside_npm(V) -> binary:match(V, [<<":">>, <<"/">>]) =/= nomatch.

system(Mf, Py, Node) ->
    Asked = case maps:get(<<"requires">>, Mf, #{}) of
                #{<<"packages">> := L} when is_list(L) -> L;
                #{<<"packages">> := _} -> throw(<<"module.json: requires.packages must be a list of package names">>);
                _ -> []
            end,
    length(Asked) =< ?MAX_PKG orelse throw(<<"module.json: requires.packages: 30 packages at most">>),
    [valid(P) || P <- Asked],
    Exe = case maps:get(<<"service">>, Mf, #{}) of
              #{<<"command">> := [E | _]} when is_binary(E) -> E;
              #{<<"command">> := C} when is_binary(C) -> case string:lexemes(C, " ") of [E | _] -> E; [] -> <<>> end;
              _ -> <<>>
          end,
    Auto = [{<<"python3">>, <<"for ", (maps:get(<<"file">>, Py))/binary>>} || Py =/= null, os:find_executable("python3") =:= false] ++
           [{<<"python3-venv">>, <<"for ", (maps:get(<<"file">>, Py))/binary>>} || Py =/= null, not venv_ok()] ++
           [{<<"npm">>, <<"for ", (maps:get(<<"file">>, Node))/binary>>} || Node =/= null, os:find_executable("npm") =:= false] ++
           [{P, <<"to run its program (", Exe/binary, ")">>} || {E, P} <- ?RUNTIMES, E =:= Exe, os:find_executable(binary_to_list(Exe)) =:= false],
    All = dedup([{P, <<>>} || P <- Asked] ++ Auto, []),
    Inst = installed([N || {N, _} <- All]),
    [#{<<"name">> => N, <<"why">> => W, <<"installed">> => lists:member(N, Inst)} || {N, W} <- All].

valid(P) when is_binary(P) ->
    re:run(P, "^[a-z0-9][a-z0-9.+-]{0,98}[a-z0-9+]$") =/= nomatch
        orelse throw(<<"module.json: requires.packages: \"", (clip(P, 60))/binary, "\" is not a package name">>),
    re:run(P, ?DENY) =:= nomatch
        orelse throw(<<"module.json: requires.packages: ", P/binary, " would change the network, the firewall or the boot of the server: not allowed">>);
valid(_) -> throw(<<"module.json: requires.packages must be a list of package names">>).

dedup([], Acc) -> lists:reverse(Acc);
dedup([{N, W} | T], Acc) -> case lists:keymember(N, 1, Acc) of true -> dedup(T, Acc); false -> dedup(T, [{N, W} | Acc]) end.

venv_ok() ->
    case os:find_executable("python3") of
        false -> false;
        P -> element(1, run(P, ["-c", "import ensurepip, venv"], "/", [], fun(_) -> ok end)) =:= 0
    end.

%% the system packages already installed (dpkg)
installed([]) -> [];
installed(Names) ->
    case os:find_executable("dpkg-query") of
        false -> [];
        Q ->
            {_, Out} = run_all(Q, ["-W", "-f=${Package} ${Status}\n" | [binary_to_list(N) || N <- Names]]),
            [N || L <- binary:split(Out, <<"\n">>, [global]), [N | St] <- [string:lexemes(L, " ")],
                  lists:suffix([<<"ok">>, <<"installed">>], St), lists:member(N, Names)]
    end.

%% the safety report with the libraries: listed, and their risks next to the others
add(R, Plan) ->
    New = risks(Plan),
    N = fun(L) -> length([x || #{<<"level">> := X} <- New, X =:= L]) end,
    Crit = maps:get(<<"critical">>, R) + N(<<"critical">>),
    Warn = maps:get(<<"warnings">>, R) + N(<<"warning">>),
    R#{<<"risks">> => lists:sort(fun(A, B) -> rank(A) =< rank(B) end, New ++ maps:get(<<"risks">>, R)),
       <<"critical">> => Crit, <<"warnings">> => Warn, <<"libraries">> => Plan,
       <<"level">> => if Crit > 0 -> <<"critical">>; Warn > 0 -> <<"warning">>; true -> <<"ok">> end}.

rank(#{<<"level">> := L, <<"file">> := F}) -> {case L of <<"critical">> -> 0; <<"warning">> -> 1; _ -> 2 end, F}.

risks(#{<<"python">> := Py, <<"node">> := Nd, <<"system">> := Sys}) ->
    Todo = [N || #{<<"name">> := N, <<"installed">> := false} <- Sys],
    [risk(<<"warning">>, <<"system_packages">>, <<"Installs system packages on the server, as administrator (apt): ", (join(Todo))/binary>>, <<"module.json">>)
     || Todo =/= []] ++
        lib_risks(Py, <<"python_libs">>, <<"Python">>, <<"PyPI">>) ++
        lib_risks(Nd, <<"node_libs">>, <<"Node.js">>, <<"the npm registry">>).

lib_risks(null, _, _, _) -> [];
lib_risks(#{<<"file">> := F, <<"packages">> := P, <<"outside">> := O}, Code, Lang, Reg) ->
    More = case length(P) > 8 of true -> <<", …"/utf8>>; false -> <<>> end,
    [risk(<<"info">>, Code, <<"Installs ", (integer_to_binary(length(P)))/binary, " ", Lang/binary, " ", (plural(length(P)))/binary,
                              " for itself only: ", (join(lists:sublist(P, 8)))/binary, More/binary>>, F) |
     [risk(<<"warning">>, <<"libs_outside">>, <<"Takes ", Lang/binary, " libraries from outside ", Reg/binary, ": ", (join(lists:sublist(O, 5)))/binary>>, F) || O =/= []]].

plural(1) -> <<"library">>;
plural(_) -> <<"libraries">>.

risk(L, C, T, F) ->
    #{<<"level">> => L, <<"code">> => C, <<"title">> => T, <<"file">> => F, <<"line">> => 0, <<"excerpt">> => <<>>, <<"count">> => 1, <<"new">> => false}.

%% ---------------------------------------------------------------- install (in the module folder, before its program starts)

install(Dir0, Mf, Log) ->
    Dir = str(Dir0),
    case try plan(Dir, Mf) catch throw:T -> T; C:Er -> logger:error("module libraries ~p:~p", [C, Er]), <<"The module's files could not be read">> end of
        #{<<"python">> := null, <<"node">> := null, <<"system">> := []} -> #{};
        #{<<"python">> := Py, <<"node">> := Nd, <<"system">> := Sys} ->
            Log(<<"[libraries] installing what the module needs">>),
            Steps = [sys_step(Sys, Log) || Sys =/= []] ++ [py_step(Dir, Py, Log) || Py =/= null] ++ [node_step(Dir, Nd, Log) || Nd =/= null],
            Ok = lists:all(fun(#{<<"ok">> := O}) -> O end, Steps),
            Log(case Ok of true -> <<"[libraries] done">>; false -> <<"[libraries] some failed (above); the module is installed anyway">> end),
            #{<<"at">> => now_iso(), <<"ok">> => Ok, <<"steps">> => Steps};
        E when is_binary(E) -> #{<<"at">> => now_iso(), <<"ok">> => false, <<"steps">> => [step(<<"check">>, false, E)]}
    end.

sys_step(Sys, Log) ->
    Names = [N || #{<<"name">> := N} <- Sys],
    case Names -- installed(Names) of
        [] -> step(<<"system">>, true, <<"Already installed: ", (join(Names))/binary>>);
        Todo ->
            Log(<<"[libraries] system packages (apt): ", (join(Todo))/binary>>),
            case run("/usr/bin/sudo", ["-n", ?HELPER, "install" | [binary_to_list(N) || N <- Todo]], "/", [], Log) of
                {0, _} -> step(<<"system">>, true, <<"Installed: ", (join(Todo))/binary>>);
                {_, L} -> step(<<"system">>, false, L)
            end
    end.

py_step(Dir, #{<<"file">> := F}, Log) ->
    case os:find_executable("python3") of
        false -> step(<<"python">>, false, <<"python3 is not installed on this server">>);
        P3 ->
            Venv = filename:join(Dir, ".venv"),
            Pip = filename:join([Venv, "bin", "pip"]),
            Made = case filelib:is_regular(Pip) of
                       true -> {0, <<>>};
                       false -> Log(<<"[libraries] python: making .venv">>), run(P3, ["-m", "venv", "--clear", Venv], Dir, [], Log)
                   end,
            case Made of
                {0, _} ->
                    Req = filename:join(Dir, binary_to_list(F)),
                    Log(<<"[libraries] python: pip install -r ", F/binary>>),
                    case run(Pip, ["install", "--disable-pip-version-check", "--no-input", "-r", Req], filename:dirname(Req),
                             [{"PIP_CACHE_DIR", cache(Dir, "pip")}, {"VIRTUAL_ENV", Venv}], Log) of
                        {0, _} -> step(<<"python">>, true, <<"Installed from ", F/binary, " in its .venv">>);
                        {_, L} -> step(<<"python">>, false, L)
                    end;
                {_, L} -> step(<<"python">>, false, <<"Its .venv could not be made: ", L/binary>>)
            end
    end.

node_step(Dir, #{<<"file">> := F, <<"lock">> := Lock}, Log) ->
    case os:find_executable("npm") of
        false -> step(<<"node">>, false, <<"npm is not installed on this server">>);
        Npm ->
            Args = case Lock of true -> ["ci"]; false -> ["install", "--no-package-lock"] end ++ ["--omit=dev", "--no-audit", "--no-fund"],
            Log(<<"[libraries] node: npm ", (list_to_binary(hd(Args)))/binary, " (", F/binary, ")">>),
            case run(Npm, Args, filename:join(Dir, filename:dirname(binary_to_list(F))),
                     [{"npm_config_cache", cache(Dir, "npm")}, {"npm_config_update_notifier", "false"}], Log) of
                {0, _} -> step(<<"node">>, true, <<"Installed from ", F/binary, " in its node_modules">>);
                {_, L} -> step(<<"node">>, false, L)
            end
    end.

step(K, Ok, D) -> #{<<"kind">> => K, <<"ok">> => Ok, <<"detail">> => clip(D, 400)}.

%% the download caches, shared by the modules (next to their folders)
cache(Dir, K) -> filename:join([filename:dirname(Dir), ".cache", K]).

%% ---------------------------------------------------------------- the program uses them

env(Dir) ->
    Venv = filename:join(Dir, ".venv"),
    Bins = [B || B <- [filename:join(Venv, "bin"), filename:join([Dir, "node_modules", ".bin"]), filename:join([Dir, "server", "node_modules", ".bin"])], filelib:is_dir(B)],
    [{"PATH", string:join(Bins ++ [os:getenv("PATH", "/usr/local/bin:/usr/bin:/bin")], ":")} || Bins =/= []] ++
        [{"VIRTUAL_ENV", Venv} || filelib:is_dir(Venv)].

%% "python3" in "command": the one of its .venv when there is one
exe(Dir, Exe0) ->
    V = filename:join([Dir, ".venv", "bin", binary_to_list(Exe0)]),
    case filelib:is_regular(V) of
        true -> V;
        false -> os:find_executable(binary_to_list(Exe0))
    end.

%% ---------------------------------------------------------------- helpers

%% {ExitCode, the line that says why it failed (or the last one)}; each line goes to the module's program log
run(Exe, Args, Cd, Env, Log) ->
    try open_port({spawn_executable, Exe}, [{args, Args}, {cd, Cd}, {env, Env}, exit_status, stderr_to_stdout, {line, 1000}, binary, hide]) of
        P -> collect(P, Log, [], erlang:monotonic_time(millisecond) + ?TIMEOUT)
    catch _:E -> {-1, np_util:bin(io_lib:format("cannot run ~s (~p)", [Exe, E]))}
    end.

collect(P, Log, Last, End) ->
    receive
        {P, {data, {_, L0}}} ->
            case trim(L0) of
                <<>> -> collect(P, Log, Last, End);
                L -> Log(<<"[libraries] ", L/binary>>), collect(P, Log, lists:sublist([L | Last], 12), End)
            end;
        {P, {exit_status, C}} -> {C, why(Last)}
    after max(0, End - erlang:monotonic_time(millisecond)) ->
        case erlang:port_info(P, os_pid) of {os_pid, Pid} -> os:cmd("kill -TERM " ++ integer_to_list(Pid)); _ -> ok end,
        catch port_close(P),
        {timeout, <<"Stopped after 20 minutes">>}
    end.

why(Last) ->
    Err = [L || L <- Last, re:run(L, "^(E:|ERROR|error:|npm error|npm ERR!|refused|not a package|apt-get not found)", [caseless]) =/= nomatch,
                re:run(L, "complete log|log of this run|A complete log", [caseless]) =:= nomatch],
    case {Err, Last} of
        {[E | _], _} -> E;
        {[], [L | _]} -> L;
        {[], []} -> <<"Failed (no output)">>
    end.

run_all(Exe, Args) ->
    P = open_port({spawn_executable, Exe}, [{args, Args}, exit_status, stderr_to_stdout, binary, hide]),
    all(P, <<>>).

all(P, Acc) ->
    receive
        {P, {data, D}} -> all(P, <<Acc/binary, D/binary>>);
        {P, {exit_status, C}} -> {C, Acc}
    after 30000 -> catch port_close(P), {timeout, Acc}
    end.

join(L) -> iolist_to_binary(lists:join(<<", ">>, L)).

trim(B) -> unicode:characters_to_binary(string:trim(safe(B))).

clip(B, N) ->
    S = safe(B),
    case string:length(S) > N of true -> <<(unicode:characters_to_binary(string:slice(S, 0, N)))/binary, "…"/utf8>>; false -> S end.

safe(B) -> case unicode:characters_to_binary(B) of U when is_binary(U) -> U; _ -> << <<C>> || <<C>> <= B, C < 128 >> end.

str(B) when is_binary(B) -> binary_to_list(B);
str(L) -> L.

now_iso() -> np_util:bin(calendar:system_time_to_rfc3339(erlang:system_time(second), [{offset, "Z"}])).
