-module(np_backupsend).
-export([send/1]).

%% Envio do backup agendado para fora do servidor: Telegram (documento no chat já
%% configurado em Alertas) e/ou S3 compatível (settings backup_s3_*). Chamado após
%% cada backup agendado com sucesso (np_dbbackup). Falha aqui nunca derruba o painel.

-define(KEYS, [<<"backup_send_telegram">>, <<"backup_s3_endpoint">>, <<"backup_s3_bucket">>,
               <<"backup_s3_access_key">>, <<"backup_s3_secret_key">>, <<"backup_s3_region">>]).

send(Name) when is_binary(Name) ->
    Path = filename:join("/var/lib/nexpanel/backups", binary_to_list(Name)),
    case filelib:is_regular(Path) of
        false -> ok;
        true ->
            S = maps:with(?KEYS, np_db:settings()),
            _ = telegram(S, Path, Name),
            _ = s3(S, Path, Name),
            ok
    end;
send(_) -> ok.

telegram(S, Path, Name) ->
    case maps:get(<<"backup_send_telegram">>, S, false) of
        true ->
            C = np_telegram:config(),
            case np_telegram:ready(C) of
                false -> logger:info("backup ~s: telegram desligado, envio pulado", [Name]), ok;
                true ->
                    Cap = io_lib:format("Backup agendado: ~ts (~ts)", [binary_to_list(Name), fmt_size(filelib:file_size(Path))]),
                    Rs = [np_telegram:send_document(maps:get(<<"token">>, C), maps:get(<<"id">>, Ch), Path, iolist_to_binary(Cap))
                          || Ch <- maps:get(<<"chats">>, C)],
                    case [E || {error, E} <- Rs] of
                        [] -> ok;
                        Errs -> logger:warning("backup ~s: falha ao enviar por telegram: ~p", [Name, Errs])
                    end
            end;
        _ -> ok
    end.

s3(S, Path, Name) ->
    Ep = maps:get(<<"backup_s3_endpoint">>, S, <<>>),
    Bucket = maps:get(<<"backup_s3_bucket">>, S, <<>>),
    AK = maps:get(<<"backup_s3_access_key">>, S, <<>>),
    SK = maps:get(<<"backup_s3_secret_key">>, S, <<>>),
    case Ep =/= <<>> andalso Bucket =/= <<>> andalso AK =/= <<>> andalso SK =/= <<>> of
        false -> ok;
        true ->
            Region = case maps:get(<<"backup_s3_region">>, S, <<>>) of <<>> -> <<"us-east-1">>; R -> R end,
            Key = <<"nexpanel/", Name/binary>>,
            case catch np_s3:put_file(Ep, Bucket, Key, {AK, SK, Region}, Path) of
                ok -> ok;
                {error, E} -> logger:warning("backup ~s: falha ao enviar para S3: ~ts", [Name, np_util:bin(E)]);
                X -> logger:warning("backup ~s: falha ao enviar para S3: ~p", [Name, X])
            end
    end.

fmt_size(N) when N >= 1073741824 -> io_lib:format("~.2f GB", [N / 1073741824]);
fmt_size(N) when N >= 1048576 -> io_lib:format("~.2f MB", [N / 1048576]);
fmt_size(N) when N >= 1024 -> io_lib:format("~.1f KB", [N / 1024]);
fmt_size(N) -> io_lib:format("~p B", [N]).
