-module(np_rcards).
%% Renewal cards (beta): each reseller's own card for his clients whose subscription ends soon (Settings > Status videos >
%% Subscription expiring soon: same days, once a day per line), and the admin's own card for the lines without a reseller
%% (owner 0). The engines draw it (renewal.go) with the days left in the language chosen, the logo, contacts and a QR code,
%% and show it over the channel (TS and HLS) instead of the server's clip. A sub-reseller without a card leaves the
%% server's clip. With the admin's approval on, a reseller's change waits for it: the approved copy is the one shown
%% (none yet: the server's clip). The admin can also turn a card off. The whole feature is off until the admin turns it on.
-export([card/1, save/3, logo/3, render/2, vers/0, def/1, options/0, set_options/3, pending_count/0,
         admin_list/0, admin_off/4, approve/3, reject/4, admin_image/2, on/0]).

-define(KINDS, [<<"website">>, <<"phone">>, <<"whatsapp">>, <<"telegram">>, <<"facebook">>, <<"messenger">>, <<"instagram">>,
                <<"tiktok">>, <<"email">>, <<"other">>]).
-define(LANGS, [<<"en">>, <<"fr">>, <<"es">>, <<"pt">>, <<"de">>, <<"off">>]).
%% what the admin approves (and what an engine draws)
-define(SNAP, "jsonb_build_object('title', title, 'body', body, 'contacts', contacts, 'qr', qr, 'style', style, 'secs', secs, 'days_lang', days_lang)").
-define(VER, "(extract(epoch FROM clock_timestamp()) * 1000)::bigint").
-define(LOGO_MAX, 1048576).

%% the owners whose card is shown -> the version of its approved copy (the engines' settings: renewal_card_ver)
vers() ->
    case on() andalso np_db:setting(<<"renewal_card_ver">>) of M when is_map(M) -> M; _ -> #{} end.

%% beta: off by default (and after an update from 1.3.0) until the admin turns it on
on() -> np_db:setting(<<"renewal_cards_on">>) =:= true.

approval() -> np_db:setting(<<"renewal_card_approval">>) =/= false.

options() -> #{<<"on">> => on(), <<"approval">> => approval(), <<"pending">> => pending_count()}.

pending_count() ->
    case on() of
        true -> np_util:int(np_db:val("SELECT count(*) FROM reseller_cards c JOIN users u ON u.id = c.owner_id WHERE c.pending AND u.role = 'reseller'", []), 0);
        false -> 0
    end.

put_setting(K, V) ->
    np_db:q("INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [K, np_util:enc(V)]),
    np_cache:ldel(settings).

%% {on} turns the feature on/off on every server; {approval} off: the changes waiting are shown at once
set_options(B, U, Ip) ->
    case maps:find(<<"on">>, B) of
        {ok, F} ->
            put_setting(<<"renewal_cards_on">>, F =:= true),
            np_log:act(U, Ip, <<"renewal_cards_on">>, <<"settings">>, null, #{<<"on">> => F =:= true});
        error -> ok
    end,
    case maps:find(<<"approval">>, B) of
        {ok, A} ->
            On = A =/= false,
            put_setting(<<"renewal_card_approval">>, On),
            On orelse np_db:q("UPDATE reseller_cards SET approved = " ?SNAP ", approved_logo = logo, approved_ver = " ?VER ", pending = false, rejected = false WHERE pending", []),
            np_log:act(U, Ip, <<"renewal_card_approval">>, <<"settings">>, null, #{<<"approval">> => On});
        error -> ok
    end,
    publish(maps:is_key(<<"on">>, B)),
    {ok, options()}.

%% a reseller writes his card only while the feature is on (the admin can prepare his own)
allowed(0) -> true;
allowed(_) -> on().

-define(OFF, {error, 403, <<"Renewal cards are turned off by the admin">>}).

card(Owner) ->
    Server = #{<<"feature_on">> => on(), <<"server_days">> => np_util:si(<<"expiring_video_days">>, 7),
               <<"server_on">> => maps:get(<<"expiring">>, case np_db:setting(<<"status_videos">>) of V when is_map(V) -> V; _ -> #{} end, true) =/= false,
               <<"approval">> => Owner =/= 0 andalso approval()},
    C = case np_db:row("SELECT enabled, admin_off, title, body, contacts::text AS contacts, qr, style, secs, days_lang, logo IS NOT NULL AS has_logo, "
                       "pending, rejected, reject_reason, approved_ver > 0 AS approved, updated_at::text AS updated_at FROM reseller_cards WHERE owner_id = $1", [Owner]) of
            undefined -> #{<<"enabled">> => false, <<"admin_off">> => false, <<"title">> => <<"Your subscription ends soon">>,
                           <<"body">> => <<"Renew now to keep watching without a break.">>, <<"contacts">> => [], <<"qr">> => -1, <<"style">> => <<"night">>,
                           <<"secs">> => 15, <<"days_lang">> => <<"en">>, <<"has_logo">> => false, <<"pending">> => false, <<"rejected">> => false, <<"reject_reason">> => <<>>,
                           <<"approved">> => false, <<"updated_at">> => null};
            R = #{<<"contacts">> := Cs} -> R#{<<"contacts">> => json:decode(Cs)}
        end,
    maps:merge(C, Server).

%% the card as written in the page: {ok, clean} or {error, why}
clean(B) ->
    T = trim(maps:get(<<"title">>, B, <<>>)),
    Bo = trim(maps:get(<<"body">>, B, <<>>)),
    Cs = [#{<<"kind">> => maps:get(<<"kind">>, C, <<>>), <<"label">> => trim(maps:get(<<"label">>, C, <<>>)), <<"value">> => trim(maps:get(<<"value">>, C, <<>>))}
          || C <- case maps:get(<<"contacts">>, B, []) of L when is_list(L) -> L; _ -> [] end, is_map(C)],
    Qr = np_util:int(maps:get(<<"qr">>, B, -1), -1),
    Secs = np_util:int(maps:get(<<"secs">>, B, 15), 15),
    St = case maps:get(<<"style">>, B, <<>>) of S when S =:= <<"alert">>; S =:= <<"light">> -> S; _ -> <<"night">> end,
    Lang = maps:get(<<"days_lang">>, B, <<"en">>),
    Bad = fun(F) -> lists:any(F, Cs) end,
    Len = fun(X) -> length(string:to_graphemes(X)) end,
    TL = Len(T),
    BL = Len(Bo),
    if
        T =:= <<>>, Bo =:= <<>>, Cs =:= [] -> {error, <<"Write a title, a message or a contact">>};
        TL > 80 -> {error, <<"The title is too long (80 characters at most)">>};
        BL > 300 -> {error, <<"The message is too long (300 characters at most)">>};
        length(Cs) > 8 -> {error, <<"8 contacts at most">>};
        true ->
            case {Bad(fun(#{<<"kind">> := K}) -> not lists:member(K, ?KINDS) end),
                  Bad(fun(#{<<"value">> := V}) -> V =:= <<>> end),
                  Bad(fun(#{<<"value">> := V, <<"label">> := Lb}) -> Len(V) > 120 orelse Len(Lb) > 24 end)} of
                {true, _, _} -> {error, <<"Unknown contact type">>};
                {_, true, _} -> {error, <<"A contact is empty: write it or remove it">>};
                {_, _, true} -> {error, <<"A contact is too long (120 characters, its name 24 at most)">>};
                _ when Qr < -1; Qr >= length(Cs) -> {error, <<"Choose the contact of the QR code again">>};
                _ when Secs < 5; Secs > 60 -> {error, <<"The card shows between 5 and 60 seconds">>};
                _ ->
                    case lists:member(Lang, ?LANGS) of
                        false -> {error, <<"Choose the language of the days left">>};
                        true -> {ok, #{<<"title">> => T, <<"body">> => Bo, <<"contacts">> => Cs, <<"qr">> => Qr, <<"style">> => St, <<"secs">> => Secs,
                                       <<"days_lang">> => Lang, <<"enabled">> => maps:get(<<"enabled">>, B, false) =:= true}}
                    end
            end
    end.

save(Owner, B, Who) ->
    case allowed(Owner) of
        true -> save_ok(Owner, B, Who);
        false -> ?OFF
    end.

save_ok(Owner, B, {U, Ip}) ->
    case clean(B) of
        {error, _} = E -> E;
        {ok, #{<<"title">> := T, <<"body">> := Bo, <<"contacts">> := Cs, <<"qr">> := Qr, <<"style">> := St, <<"secs">> := Secs,
               <<"days_lang">> := Lang, <<"enabled">> := En}} ->
            np_db:q("INSERT INTO reseller_cards(owner_id, enabled, title, body, contacts, qr, style, secs, days_lang) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9) "
                    "ON CONFLICT (owner_id) DO UPDATE SET enabled = EXCLUDED.enabled, title = EXCLUDED.title, body = EXCLUDED.body, contacts = EXCLUDED.contacts, "
                    "qr = EXCLUDED.qr, style = EXCLUDED.style, secs = EXCLUDED.secs, days_lang = EXCLUDED.days_lang, updated_at = now()",
                    [Owner, En, T, Bo, np_util:enc(Cs), Qr, St, Secs, Lang]),
            review(Owner),
            np_log:act(U, Ip, <<"renewal_card">>, <<"reseller_cards">>, Owner, #{<<"enabled">> => En, <<"contacts">> => length(Cs)}),
            {ok, card(Owner)}
    end.

%% after a change: the same as the approved copy -> nothing to approve; else approved at once (the admin's own card,
%% approval off) or waiting for the admin
review(Owner) ->
    Same = np_db:val("SELECT approved IS NOT DISTINCT FROM " ?SNAP " AND logo IS NOT DISTINCT FROM approved_logo FROM reseller_cards WHERE owner_id = $1", [Owner]),
    case Same =:= true orelse Owner =:= 0 orelse not approval() of
        true when Same =:= true -> np_db:q("UPDATE reseller_cards SET pending = false WHERE owner_id = $1", [Owner]);
        true -> approve_row(Owner);
        false -> np_db:q("UPDATE reseller_cards SET pending = true, rejected = false, reject_reason = '' WHERE owner_id = $1", [Owner])
    end,
    publish().

approve_row(Owner) ->
    np_db:q("UPDATE reseller_cards SET approved = " ?SNAP ", approved_logo = logo, approved_ver = " ?VER ", pending = false, rejected = false, reject_reason = '' WHERE owner_id = $1", [Owner]).

%% {data: base64 PNG / JPG} sets the logo (checked by the engine that draws it), {data: null} removes it
logo(Owner, B, Who) ->
    case allowed(Owner) of
        true -> logo_ok(Owner, B, Who);
        false -> ?OFF
    end.

logo_ok(Owner, B, {U, Ip}) ->
    case maps:get(<<"data">>, B, null) of
        null ->
            np_db:q("UPDATE reseller_cards SET logo = NULL, updated_at = now() WHERE owner_id = $1", [Owner]),
            review(Owner),
            np_log:act(U, Ip, <<"renewal_card_logo">>, <<"reseller_cards">>, Owner, #{<<"removed">> => true}),
            {ok, card(Owner)};
        D when is_binary(D), byte_size(D) =< (?LOGO_MAX * 4) div 3 + 4 ->
            case catch base64:decode(D) of
                Img = <<137, "PNG", _/binary>> when byte_size(Img) =< ?LOGO_MAX -> store_logo(Owner, Img, U, Ip);
                Img = <<16#FF, 16#D8, 16#FF, _/binary>> when byte_size(Img) =< ?LOGO_MAX -> store_logo(Owner, Img, U, Ip);
                _ -> {error, <<"The logo must be a PNG or JPG picture of 1 MB at most">>}
            end;
        _ -> {error, <<"The logo must be a PNG or JPG picture of 1 MB at most">>}
    end.

store_logo(Owner, Img, U, Ip) ->
    case draw(#{<<"title">> => <<"Logo">>, <<"logo">> => base64:encode(Img), <<"days">> => 3}) of
        {error, _} = E -> E;
        {ok, _} ->
            np_db:q("INSERT INTO reseller_cards(owner_id, logo) VALUES ($1, $2) ON CONFLICT (owner_id) DO UPDATE SET logo = EXCLUDED.logo, updated_at = now()", [Owner, Img]),
            review(Owner),
            np_log:act(U, Ip, <<"renewal_card_logo">>, <<"reseller_cards">>, Owner, #{<<"bytes">> => byte_size(Img)}),
            {ok, card(Owner)}
    end.

%% the picture of the card as written in the page (not saved yet), with the logo and 3 days left
render(Owner, B) ->
    case allowed(Owner) andalso clean(B) of
        false -> ?OFF;
        {error, _} = E -> E;
        {ok, C} -> draw(C#{<<"logo">> => b64(np_db:val("SELECT logo FROM reseller_cards WHERE owner_id = $1", [Owner])), <<"days">> => 3})
    end.

draw(C) ->
    case np_cluster:card_call("/renewal_render", C, 15000) of
        {200, P = <<137, "PNG", _/binary>>} -> {ok, P};
        {error, no_lb} -> {error, <<"No load balancer is online to draw the card">>};
        {400, J} -> {error, try maps:get(<<"error">>, json:decode(J)) catch _:_ -> <<"The card could not be drawn">> end};
        {error, {lbs, F}} -> {error, np_cluster:card_error(F)};
        _ -> {error, <<"The streaming engine could not draw the card">>}
    end.

b64(L) when is_binary(L) -> base64:encode(L);
b64(_) -> <<>>.

%% the approved copy for an engine (only while it is shown)
def(Owner) ->
    case on() andalso np_db:row("SELECT approved::text AS a, approved_logo AS l, approved_ver AS v FROM reseller_cards "
                   "WHERE owner_id = $1 AND enabled AND NOT admin_off AND approved_ver > 0", [Owner]) of
        #{<<"a">> := A, <<"l">> := L, <<"v">> := V} when is_binary(A) -> {ok, (json:decode(A))#{<<"logo">> => b64(L), <<"ver">> => V}};
        _ -> {error, not_found}
    end.

%% the versions the engines follow (none while the feature is off: vers/0); pushed to every server at once
publish() -> publish(false).

publish(Force) ->
    M = maps:from_list([{integer_to_binary(I), V} || #{<<"owner_id">> := I, <<"approved_ver">> := V} <- np_db:rows(
        "SELECT c.owner_id, c.approved_ver FROM reseller_cards c WHERE c.enabled AND NOT c.admin_off AND c.approved_ver > 0 "
        "AND (c.owner_id = 0 OR EXISTS (SELECT 1 FROM users u WHERE u.id = c.owner_id AND u.role = 'reseller'))", [])]),
    Old = case np_db:setting(<<"renewal_card_ver">>) of X when is_map(X) -> X; _ -> #{} end,
    M =:= Old orelse put_setting(<<"renewal_card_ver">>, M),
    case M =/= Old orelse Force of
        true -> spawn(fun() -> catch np_admin:ctrl_all("/reload_settings", #{}) end), ok;
        false -> ok
    end.

%% ---------- admin ----------

admin_list() ->
    [R#{<<"contacts">> => json:decode(Cs)} || R = #{<<"contacts">> := Cs} <- np_db:rows(
        "SELECT c.owner_id AS id, u.username AS reseller, c.enabled, c.admin_off, c.title, c.contacts::text AS contacts, c.logo IS NOT NULL AS has_logo, "
        "c.pending, c.rejected, c.reject_reason, c.approved_ver > 0 AS approved, c.updated_at::text AS updated_at "
        "FROM reseller_cards c JOIN users u ON u.id = c.owner_id AND u.role = 'reseller' ORDER BY c.pending DESC, c.updated_at DESC", [])].

admin_off(Id, Off, U, Ip) ->
    case np_db:q("UPDATE reseller_cards SET admin_off = $2 WHERE owner_id = $1 AND owner_id > 0", [Id, Off]) of
        {ok, 0} -> {error, <<"Not found">>};
        _ ->
            publish(),
            np_log:act(U, Ip, <<"renewal_card_admin_off">>, <<"reseller_cards">>, Id, #{<<"admin_off">> => Off}),
            ok
    end.

approve(Id, U, Ip) ->
    case np_db:val("SELECT pending FROM reseller_cards WHERE owner_id = $1 AND owner_id > 0", [Id]) of
        true ->
            approve_row(Id),
            publish(),
            np_log:act(U, Ip, <<"renewal_card_approved">>, <<"reseller_cards">>, Id, #{}),
            ok;
        _ -> {error, <<"Nothing waits for approval">>}
    end.

%% the reason (optional) is shown to the reseller until his next change
reject(Id, Reason0, U, Ip) ->
    Reason = trim(Reason0),
    case length(string:to_graphemes(Reason)) > 300 of
        true -> {error, <<"The reason is too long (300 characters at most)">>};
        false ->
            case np_db:q("UPDATE reseller_cards SET pending = false, rejected = true, reject_reason = $2 WHERE owner_id = $1 AND owner_id > 0 AND pending", [Id, Reason]) of
                {ok, 1} -> np_log:act(U, Ip, <<"renewal_card_rejected">>, <<"reseller_cards">>, Id, #{<<"reason">> => Reason}), ok;
                _ -> {error, <<"Nothing waits for approval">>}
            end
    end.

%% the card as it is shown (approved) or as the reseller wrote it last (draft)
admin_image(Id, Which) ->
    Sql = case Which of
              <<"approved">> -> "SELECT approved::text AS a, approved_logo AS l FROM reseller_cards WHERE owner_id = $1 AND approved IS NOT NULL";
              _ -> "SELECT " ?SNAP "::text AS a, logo AS l FROM reseller_cards WHERE owner_id = $1"
          end,
    case np_db:row(Sql, [Id]) of
        #{<<"a">> := A, <<"l">> := L} -> draw((json:decode(A))#{<<"logo">> => b64(L), <<"days">> => 3});
        _ -> {error, not_found}
    end.

trim(B) when is_binary(B) -> string:trim(B);
trim(_) -> <<>>.
