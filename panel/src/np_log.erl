-module(np_log).
-export([act/6, stream/3, stream/4]).

act(User, Ip, Action, Type, Id, Details) ->
    {Uid, Name, Role} = case User of
                            #{<<"id">> := I, <<"username">> := N, <<"role">> := R} -> {I, N, R};
                            _ -> {null, <<"system">>, <<"system">>}
                        end,
    np_db:q("INSERT INTO activity_log(actor_id, actor_name, role, action, target_type, target_id, details, ip) "
            "VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)",
            [Uid, Name, Role, Action, Type, Id, np_util:enc(secretless(Details)), Ip]).

%% secrets never reach the activity log
secretless(D) when is_map(D) -> maps:without([<<"drm_keys">>, <<"password">>, <<"ssh_password">>], D);
secretless(D) -> D.

stream(Id, Level, Msg) -> stream(Id, Level, Msg, 1).
stream(Id, Level, Msg, Node) ->
    np_alerts:stream_event(Id, Level, Msg, Node),
    np_db:q("INSERT INTO stream_log(stream_id, level, message, node_id) VALUES ($1,$2,$3,$4)", [Id, Level, Msg, Node]).
