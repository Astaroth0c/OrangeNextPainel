-module(np_epgmatch).
-export([match_all/0, match_source/1, match_category/1, match_streams/1, unmatched/0, assign/3, norm/1, clean/1,
         affixes/1, variants/2, bare/2, search/2, langs/2]).

%% Automatic TV-guide linking: each category can use one EPG source; channels are matched by name / guide id.
%% Only sure matches are applied, the others are left without guide and listed for review (epg_auto = 'review').
%% Words that start or end most names of a category (provider tags like "Telus", "PrimeVideo") are detected and
%% ignored; guide names are also indexed without article ("Le Canal Vie"), without parenthesis and by abbreviation
%% ("Réseau des Sports (RDS)"); quality twins ("Super Écran 3" / "Super Écran 3 HD") count as one programme.
%% Channel names lose their country prefix ("CHILE : ", "LAT DEPORTE | ") and [tags]; US / Canadian locals are found by
%% their call sign ("US : EL PASO TX KFOX" = "KFOX-DT"); a West feed looks for the guide's Pacific feed first.

-define(TAGS, [<<"primevideo">>, <<"amazon">>, <<"prime">>, <<"dazn">>, <<"ott">>, <<"backup">>, <<"alt">>, <<"multi">>, <<"vip">>, <<"test">>]).
-define(LANGS, [<<"fr">>, <<"en">>, <<"eng">>, <<"fra">>, <<"us">>, <<"usa">>, <<"uk">>, <<"ca">>, <<"qc">>]).
-define(GENERIC, [<<"ici">>, <<"tv">>, <<"tele">>, <<"channel">>, <<"network">>, <<"canada">>, <<"canadian">>, <<"feed">>,
                  <<"the">>, <<"le">>, <<"la">>, <<"les">>, <<"l">>, <<"english">>, <<"canal">>]).
-define(PLAIN, [<<"tv">>, <<"channel">>]).
-define(COUNTRIES, [<<"canada">>, <<"usa">>, <<"us">>, <<"uk">>, <<"america">>, <<"france">>, <<"brazil">>, <<"brasil">>, <<"mexico">>,
                    <<"argentina">>, <<"chile">>, <<"peru">>, <<"colombia">>, <<"espana">>, <<"spain">>, <<"italia">>, <<"italy">>,
                    <<"deutschland">>, <<"germany">>, <<"portugal">>, <<"polska">>, <<"poland">>, <<"latino">>, <<"latam">>]).
-define(REGIONS, "pacific|east|west|est|ouest|mountain|atlantic|central|eastern|western|ontario|quebec").
-define(ARTICLES, [<<"le">>, <<"la">>, <<"les">>, <<"l">>, <<"the">>]).
-define(FUZZY_CTE, "WITH c AS (SELECT channel_id, display_name, icon, btrim(regexp_replace(regexp_replace(translate(lower(display_name), "
                   "'àáâäãåéèêëíìîïóòôöõúùûüçñÿ', 'aaaaaaeeeeiiiiooooouuuucny'), '\\m(fhd|uhd|hd|sd|4k|8k)\\M', ' ', 'g'), "
                   "'[^a-z0-9+&]+', ' ', 'g')) AS n FROM epg_channels WHERE source_id = $1) ").

strip_accents(B) ->
    case unicode:characters_to_nfd_binary(B) of
        N when is_binary(N) -> re:replace(N, "\\p{Mn}", "", [global, unicode, {return, binary}]);
        _ -> B
    end.

%% the same word written two ways ("Sportsnet One" = "Sportsnet 1", "TNT Sport" = "TNT Sports", "Nat Geo")
-define(SAME, [{"\\bsports\\b", "sport"}, {"\\bone\\b", "1"}, {"\\btwo\\b", "2"}, {"\\bthree\\b", "3"},
               {"\\bnational geographic\\b", "nat geo"}, {"\\bsnet\\b", "sportsnet"}, {"\\bsky ?sp\\b", "sky sport"},
               {"\\btelevision\\b", "tv"}]).

%% readable form used for similarity: lowercase, no accents, no country prefix or quality tags
clean(B) ->
    %% glued words of guide names: "CalgaryFlames" = "Calgary Flames"
    B1 = re:replace(np_util:bin(B), "(?<=\\p{Ll})(?=\\p{Lu})", " ", [global, {return, binary}, unicode]),
    L = re:replace(strip_accents(string:lowercase(B1)), "\\s\\+\\s", " \\& ", [global, {return, binary}, unicode]),
    S1 = re:replace(L, "^\\s*(\\[[^\\]]*\\]|\\([^\\)]*\\)|[a-z]{2,3}\\s*[:|]|[a-z]{2,3}\\s+-\\s+)\\s*", "", [{return, binary}, unicode]),
    S2 = re:replace(S1, "\\b(fhd|uhd|hd|sd|4k|8k|hevc|h265|h264|1080p|1080i|720p|2160p|50fps|60fps|backup|raw|vip|hq|lq)\\b", " ", [global, {return, binary}, unicode]),
    S3 = re:replace(S2, "[^a-z0-9+&]+", " ", [global, {return, binary}, unicode]),
    S4 = re:replace(S3, "\\bprime video\\b", "primevideo", [global, {return, binary}]),
    S5 = lists:foldl(fun({F, T}, X) -> re:replace(X, F, T, [global, {return, binary}]) end, S4, ?SAME),
    string:trim(re:replace(S5, "\\s+", " ", [global, {return, binary}])).

%% a channel's name: no long country prefix ("CHILE : ", "LAT DEPORTE | "), no [tags], no "(PR)" (a "(Pacific)" feed stays)
chan(Name) ->
    N0 = re:replace(np_util:bin(Name), "^\\s*\\p{L}[\\p{L} ]{1,23}[:|]\\s*(?=\\S)", "", [unicode, {return, binary}]),
    N1 = re:replace(N0, "\\[[^\\]]*\\]", " ", [global, unicode, {return, binary}]),
    case re:run(N1, "\\(([^)]*)\\)", [global, {capture, [0, 1], binary}, unicode]) of
        {match, Ms} -> lists:foldl(fun([P, In], X) ->
                                           case re:run(clean(In), "\\b(" ?REGIONS ")\\b") of
                                               nomatch -> binary:replace(X, P, <<" ">>);
                                               _ -> X
                                           end
                                   end, N1, Ms);
        _ -> N1
    end.

key(Clean) -> binary:replace(binary:replace(binary:replace(Clean, <<"&">>, <<"and">>, [global]), <<"+">>, <<"plus">>, [global]), <<" ">>, <<>>, [global]).

norm(B) -> key(clean(B)).

words(C) -> binary:split(C, <<" ">>, [global, trim_all]).

join(W) -> iolist_to_binary(lists:join(<<" ">>, W)).

id_norm(Id) ->
    L = string:lowercase(Id),
    L1 = re:replace(L, "@.*$", "", [{return, binary}]),
    norm(re:replace(L1, "\\.[a-z]{2,3}[0-9]?$", "", [{return, binary}])).

dearticle([A | T] = W) when T =/= [] -> case lists:member(A, ?ARTICLES) of true -> T; false -> W end;
dearticle(W) -> W.

%% ---- prefixes / suffixes shared by many names of a category ----
affixes(Names) ->
    Ws = [W || W <- [words(clean(chan(N))) || N <- Names], W =/= []],
    Whole = sets:from_list([T || [T] <- Ws], [{version, 2}]),
    learn(Ws, Whole, [], [], 3).

learn(_, _, P, S, 0) -> {P, S};
learn(Ws, Whole, P, S, K) ->
    Multi = [W || W <- Ws, length(W) >= 2],
    Min = max(3, length(Ws) div 4),
    All = count([T || W <- Multi, T <- lists:usort(W)]),
    Ok = fun(T, C) -> C >= Min andalso byte_size(T) >= 2 andalso not is_num(T) andalso not sets:is_element(T, Whole)
                      andalso C * 5 >= maps:get(T, All, C) * 4 end,
    NP = [T || {T, C} <- maps:to_list(count([hd(W) || W <- Multi])), Ok(T, C)] -- P,
    NS = [T || {T, C} <- maps:to_list(count([lists:last(W) || W <- Multi])), Ok(T, C)] -- S,
    case NP ++ NS of
        [] -> {P, S};
        _ -> learn([cut(W, NP, NS) || W <- Ws], Whole, P ++ NP, S ++ NS, K - 1)
    end.

count(L) -> lists:foldl(fun(T, A) -> maps:update_with(T, fun(X) -> X + 1 end, 1, A) end, #{}, L).

is_num(T) -> re:run(T, "^[0-9+]+$") =/= nomatch.

cut(W, Pre, Suf) -> cut_suf(cut_pre(W, Pre), Suf).
cut_pre([H | T] = W, Pre) when T =/= [] -> case lists:member(H, Pre) of true -> T; false -> W end;
cut_pre(W, _) -> W.
cut_suf(W, Suf) when length(W) >= 2 -> case lists:member(lists:last(W), Suf) of true -> lists:droplast(W); false -> W end;
cut_suf(W, _) -> W.

repeat(F, W) -> repeat(F, W, 4).
repeat(_, W, 0) -> W;
repeat(F, W, K) -> case F(W) of W -> W; W2 -> repeat(F, W2, K - 1) end.

%% names to try, most faithful first: full, without suffix, without prefix, without both (+ without article)
variants(Name, {Pre0, Suf0}) ->
    Pre = Pre0 ++ ?TAGS ++ ?LANGS, Suf = Suf0 ++ ?TAGS,
    W = words(clean(chan(Name))),
    Cuts = [W, repeat(fun(X) -> cut_suf(X, Suf) end, W), repeat(fun(X) -> cut_pre(X, Pre) end, W), repeat(fun(X) -> cut(X, Pre, Suf) end, W)],
    Ws = lists:append([[X | element(1, feed(X))] || X <- Cuts]),
    Ws1 = Ws ++ [dearticle(X) || X <- Ws],
    %% "Grit TV" = "Grit", "Sinema TV Aile" = "Sinema Aile"
    Plain = [P || X <- Ws1, P <- [[Y || Y <- X, not lists:member(Y, ?PLAIN)]], P =/= X, byte_size(iolist_to_binary(P)) >= 3],
    Ws2 = Ws1 ++ [lists:droplast(X) || X <- Ws1, length(X) >= 2, lists:last(X) =:= <<"1">>]
        ++ [repeat(fun(Y) -> cut_suf(Y, ?COUNTRIES) end, X) || X <- Ws1] ++ Plain ++ lists:append([element(2, feed(X)) || X <- Cuts]),
    uniq([join(X) || X <- Ws2, X =/= []]).

%% the feed: West looks for the guide's Pacific feed (else the main one, last); East is the main feed
-define(WEST, [<<"west">>, <<"ouest">>, <<"pacific">>]).
-define(EAST, [<<"east">>, <<"est">>]).
feed(W) ->
    case {[X || X <- W, lists:member(X, ?WEST)], [X || X <- W, lists:member(X, ?EAST)]} of
        {[_ | _], _} -> {[[case lists:member(X, ?WEST) of true -> <<"pacific">>; false -> X end || X <- W]], [W -- ?WEST]};
        {[], [_ | _]} -> {[W -- ?EAST], []};
        _ -> {[], []}
    end.

%% the name without any detected prefix / suffix (used for similarity)
bare(Name, {Pre, Suf}) -> join(repeat(fun(X) -> cut(X, Pre ++ ?TAGS ++ ?LANGS, Suf ++ ?TAGS ++ ?WEST ++ ?EAST) end, words(clean(chan(Name))))).

uniq(L) -> uniq(L, []).
uniq([], Acc) -> lists:reverse(Acc);
uniq([H | T], Acc) -> case lists:member(H, Acc) of true -> uniq(T, Acc); false -> uniq(T, [H | Acc]) end.

cat_affixes(Cat) -> affixes([N || #{<<"name">> := N} <- np_db:rows("SELECT name FROM streams WHERE category_id = $1 OR $1 = ANY(category_ids)", [Cat])]).

%% a channel follows the guide of its main category, else of the first of its other categories that has one
-define(GUIDE_CAT, "CROSS JOIN LATERAL (SELECT c.id AS gcat, c.epg_source_id AS gsrc FROM categories c WHERE c.epg_source_id IS NOT NULL "
                   "AND (c.id = s.category_id OR c.id = ANY(s.category_ids)) ORDER BY (c.id = s.category_id) DESC, c.id LIMIT 1) g ").

%% ---- runs ----
match_all() ->
    sum([match_category(C) || #{<<"id">> := C} <- np_db:rows("SELECT id FROM categories WHERE kind = 'live' AND epg_source_id IS NOT NULL", [])]).

match_source(Src) ->
    sum([match_category(C) || #{<<"id">> := C} <- np_db:rows("SELECT id FROM categories WHERE kind = 'live' AND epg_source_id = $1", [Src])]).

match_category(Cat) ->
    case np_db:row("SELECT epg_source_id FROM categories WHERE id = $1", [Cat]) of
        #{<<"epg_source_id">> := Src} when is_integer(Src) ->
            match(Src, np_db:rows("SELECT s.id, s.name, s.epg_channel_id, s.epg_auto FROM streams s " ?GUIDE_CAT
                                  "WHERE g.gcat = $1 AND s.epg_auto NOT IN ('manual', 'none')", [Cat]),
                  cat_affixes(Cat));
        _ -> sum([])
    end.

match_streams([]) -> ok;
match_streams(Ids) ->
    Rows = np_db:rows("SELECT s.id, s.name, s.epg_channel_id, s.epg_auto, g.gcat AS category_id, g.gsrc AS epg_source_id FROM streams s " ?GUIDE_CAT
                      "WHERE s.id = ANY($1::bigint[]) AND s.epg_auto NOT IN ('manual', 'none')", [Ids]),
    Groups = lists:foldl(fun(R = #{<<"epg_source_id">> := S, <<"category_id">> := C}, A) -> maps:update_with({S, C}, fun(L) -> [R | L] end, [R], A) end, #{}, Rows),
    sum([match(S, L, cat_affixes(C)) || {{S, C}, L} <- maps:to_list(Groups)]).

sum(L) ->
    lists:foldl(fun(M, A) ->
                        maps:fold(fun(<<"ignored">>, V, B) -> maps:update_with(<<"ignored">>, fun(X) -> lists:usort(X ++ V) end, V, B);
                                     (K, V, B) -> maps:update_with(K, fun(X) -> X + V end, V, B) end, A, M)
                end, #{<<"matched">> => 0, <<"review">> => 0, <<"kept">> => 0, <<"ignored">> => []}, L).

match(_, [], _) -> sum([]);
match(Src, Streams, Aff = {P, S}) ->
    Chans = np_db:rows("SELECT channel_id, display_name FROM epg_channels WHERE source_id = $1", [Src]),
    Ids = sets:from_list([C || #{<<"channel_id">> := C} <- Chans], [{version, 2}]),
    %% guide channels with programmes ahead: a channel never takes (nor keeps, when better exists) an empty one
    Live = sets:from_list([C || #{<<"channel_id">> := C} <- np_db:rows("SELECT DISTINCT channel_id FROM epg_programmes WHERE source_id = $1 AND stop_at > now()", [Src])], [{version, 2}]),
    Idx = erlang:append_element(index(Chans), Live),
    Res = [one(Src, St, Ids, Idx, Aff) || St <- Streams],
    #{<<"matched">> => length([x || matched <- Res]), <<"review">> => length([x || review <- Res]),
      <<"kept">> => length([x || kept <- Res]), <<"ignored">> => lists:usort(P ++ S)}.

%% guide index: main keys (name, guide id, without article, without parenthesis) and abbreviation keys
index(Chans) ->
    Add = fun(Ks, C, M) -> lists:foldl(fun(<<>>, A) -> A; (K, A) -> maps:update_with(K, fun(L) -> [C | L] end, [C], A) end, M, lists:usort(Ks)) end,
    {Prim, Sec} = lists:foldl(
                    fun(#{<<"channel_id">> := C, <<"display_name">> := N}, {P, S}) ->
                            Cl = clean(N),
                            %% "(RDS)" can go, "(Pacific)" is another feed of the channel and must stay
                            NoPar = case re:run(Cl, "\\b(" ?REGIONS ")\\b") of
                                        nomatch -> clean(re:replace(N, "\\([^)]*\\)|\\[[^\\]]*\\]", " ", [global, {return, binary}, unicode]));
                                        _ -> Cl
                                    end,
                            Abbr = case re:run(N, "\\(([^)]*)\\)|\\[([^\\]]*)\\]", [global, {capture, all_but_first, binary}, unicode]) of
                                       {match, Ms} -> [key(clean(X)) || M <- Ms, X <- M, X =/= <<>>];
                                       _ -> []
                                   end,
                            %% "Canal HBO Pop" = "HBO Pop" (not "Canal D", "Canal 13")
                            Canal = case words(NoPar) of
                                        [<<"canal">> | R = [_ | _]] ->
                                            J = join(R),
                                            [key(J) || byte_size(J) >= 2, not is_num(J), not lists:member(J, ?GENERIC)];
                                        _ -> []
                                    end,
                            %% "BabyFirst TV" = "BabyFirst"
                            Plain = [key(J) || [_ | _] = Wn <- [words(NoPar)], lists:member(lists:last(Wn), ?PLAIN), J <- [join(lists:droplast(Wn))], byte_size(J) >= 3],
                            {Add([key(Cl), key(join(dearticle(words(Cl)))), id_norm(C), key(NoPar), key(join(dearticle(words(NoPar))))] ++ Plain, C, P),
                             Add(Abbr ++ Canal, C, S)}
                    end, {#{}, #{}}, Chans),
    %% call signs of local stations: "KFOX-DT", "WBGH-CD", "CHCH-DT" (the full-power -DT before its -LD / -CD relays)
    Rank = #{<<"DT">> => 1, <<"CD">> => 2, <<"LD">> => 3, <<"LP">> => 4},
    Calls = lists:foldl(fun(#{<<"channel_id">> := C, <<"display_name">> := N}, M) ->
                                case re:run(N, "^\\s*([KWC][A-Z]{2,3})-(DT|LD|CD|LP|TV|CA|HD)\\s*$", [{capture, [1, 2], binary}]) of
                                    {match, [K, T]} ->
                                        E = {maps:get(T, Rank, 5), C},
                                        maps:update_with(string:lowercase(K), fun(O) -> min(O, E) end, E, M);
                                    _ -> M
                                end
                        end, #{}, Chans),
    {Prim, Sec, maps:from_list([{C, N} || #{<<"channel_id">> := C, <<"display_name">> := N} <- Chans]),
     [{GW, C} || #{<<"channel_id">> := C, <<"display_name">> := N} <- Chans, W0 <- [words(clean(N))], GW <- [W0 | [tl(W0) || W0 =/= [], hd(W0) =:= <<"canal">>, tl(W0) =/= []]]],
     Calls}.

%% a guide channel the channel already has (from its provider, an import) is kept when it has programmes and fits the
%% name; else the guide's own match replaces it ("Calgary Flames" on the provider's empty "ppv.5202": "CalgaryFlames.nhl")
one(Src, #{<<"id">> := Id, <<"name">> := Name, <<"epg_channel_id">> := Cur}, Ids, Idx, Aff) ->
    Live = element(6, Idx),
    In = Cur =/= <<>> andalso sets:is_element(Cur, Ids),
    case In andalso sets:is_element(Cur, Live) andalso fits(Name, Cur, element(3, Idx), Aff) of
        true -> kept;
        false ->
            case pick(Src, Name, Idx, Aff) of
                undefined when In -> kept;
                undefined -> set(Id, <<>>, <<"review">>, null), review;
                Cur -> kept;
                C when In ->
                    case sets:is_element(C, Live) orelse not sets:is_element(Cur, Live) of
                        true -> set(Id, C, <<"auto">>, Src), matched;
                        false -> kept
                    end;
                C -> set(Id, C, <<"auto">>, Src), matched
            end
    end.

fits(Name, Cur, Names, Aff) ->
    Ks = [key(V) || V <- variants(Name, Aff)],
    lists:member(key(clean(maps:get(Cur, Names, <<>>))), Ks) orelse lists:member(id_norm(Cur), Ks).

pick(Src, Name, {Prim, Sec, Names, Ws, Calls, Live}, Aff) ->
    %% "Sportsnet 1" is not "Sportsnet" when the guide also has a "... 2"
    Cw = words(clean(chan(Name))),
    Vs = [V || V <- variants(Name, Aff), not (lists:last([<<>> | Cw]) =:= <<"1">> andalso words(V) =/= Cw andalso numbered(words(V), Ws))],
    HD = re:run(Name, "(?i)\\b(hd|fhd|uhd|4k)\\b") =/= nomatch,
    R = fun(Cs) -> resolve(shift(Name, Cs, Names), Names, HD, Live) end,
    case hit([key(V) || V <- Vs], Prim) of
        {ok, K, Cs} -> R(exact(K, Cs, Names));
        none ->
            case hit([key(V) || V <- Vs], Sec) of
                {ok, _, Cs} -> R(Cs);
                none ->
                    B = bare(Name, Aff),
                    case {calls(words(B) ++ words(clean(Name)), Calls), within(words(B), Ws)} of
                        {[_ | _] = Cs, _} -> R(Cs);
                        {[], []} -> fuzzy(Src, Name, B, Names, HD, Live);
                        {[], Cs} -> R(Cs)
                    end
            end
    end.

%% a guide channel of the same words with another number after them
numbered(Vw, Ws) -> lists:any(fun({W, _}) -> after_num(Vw, W) end, Ws).
after_num(Vw, W) when length(W) > length(Vw) ->
    case lists:prefix(Vw, W) of
        true -> N = lists:nth(length(Vw) + 1, W), is_num(N) andalso N =/= <<"1">>;
        false -> after_num(Vw, tl(W))
    end;
after_num(_, _) -> false.

%% the guide channels whose own name is the key found (not only once their "(...)" is gone)
exact(K, Cs, Names) -> case [C || C <- Cs, key(clean(maps:get(C, Names, <<>>))) =:= K] of [] -> Cs; E -> E end.

%% a +1 channel (an hour later) only with a +1 guide channel, and the other way round
shift(Name, Cs, Names) -> [C || C <- Cs, plus1(maps:get(C, Names, <<>>)) =:= plus1(Name)].
plus1(N) -> re:run(N, "\\+\\s?1(?![0-9])") =/= nomatch.

%% the guide's local stations named in the channel's name by their call sign
calls(Ws, Calls) when map_size(Calls) > 0 ->
    lists:usort([C || W <- Ws, re:run(W, "^[kwc][a-z]{2,3}$") =/= nomatch, {_, C} <- [maps:get(W, Calls, {0, none})], C =/= none]);
calls(_, _) -> [].

%% guide names that are the channel's name plus up to 2 generic words around it ("Explora" = "ICI Explora")
%% (a short name only with a country: "AMC" = "AMC Canada")
within(Bw, Ws) when length(Bw) >= 1 ->
    case byte_size(iolist_to_binary(Bw)) of
        N when N >= 4 -> [C || {W, C} <- Ws, around(Bw, W, ?GENERIC ++ ?COUNTRIES)];
        N when N >= 3 -> [C || {W, C} <- Ws, around(Bw, W, ?COUNTRIES ++ ?PLAIN)];
        _ -> []
    end;
within(_, _) -> [].

around(Bw, W, Gen) ->
    Extra = length(W) - length(Bw),
    Extra >= 1 andalso Extra =< 2 andalso
        (lists:prefix(Bw, W) andalso generic(lists:nthtail(length(Bw), W), Gen)
         orelse lists:suffix(Bw, W) andalso generic(lists:sublist(W, Extra), Gen)).

generic(L, Gen) -> lists:all(fun(T) -> lists:member(T, Gen) end, L).

hit([], _) -> none;
hit([K | T], M) -> case maps:get(K, M, []) of [] -> hit(T, M); Cs -> {ok, K, lists:usort(Cs)} end.

%% several guide channels: fine only when they are quality twins of one programme
resolve([], _, _, _) -> undefined;
resolve([C], _, _, _) -> C;
resolve(Cs, Names, HD, Live) ->
    case lists:usort([key(clean(maps:get(C, Names, <<>>))) || C <- Cs]) of
        [_] -> quality(Cs, Names, HD, Live);
        _ -> undefined
    end.

%% twins of one programme: the one with programmes ahead, then the right quality
quality(Cs0, Names, HD, Live) ->
    Cs = case [C || C <- Cs0, sets:is_element(C, Live)] of [] -> Cs0; L -> L end,
    IsHD = fun(C) -> re:run(maps:get(C, Names, <<>>), "(?i)\\b(hd|fhd|uhd|4k)\\b") =/= nomatch end,
    case [C || C <- lists:sort(Cs), IsHD(C) =:= HD] of
        [C | _] -> C;
        [] -> hd(lists:sort(Cs))
    end.

%% sure fuzzy match only: very similar and clearly better than the next (different) programme, with the same numbers,
%% every word of the channel's name (a close one: "Hystory") and the same +1
fuzzy(_, _, <<>>, _, _, _) -> undefined;
fuzzy(Src, Name, Q, Names, HD, Live) ->
    Qw = words(Q),
    Ok = fun(N) -> nums(words(N)) =:= nums(Qw) andalso covered(Qw, words(N)) end,
    Rows = [R || R = #{<<"channel_id">> := C, <<"n">> := N} <- np_db:rows(fsql("SELECT channel_id, n, similarity(n, $2)::float8 AS s FROM c WHERE n % $2 ORDER BY s DESC, channel_id LIMIT 8"), [Src, Q]),
                 Ok(clean(N)), plus1(maps:get(C, Names, <<>>)) =:= plus1(Name)],
    Groups = lists:foldl(fun(#{<<"channel_id">> := C, <<"n">> := N, <<"s">> := S}, Acc) ->
                                 case lists:keyfind(N, 1, Acc) of
                                     {N, S0, L} -> lists:keyreplace(N, 1, Acc, {N, S0, [C | L]});
                                     false -> Acc ++ [{N, S, [C]}]
                                 end
                         end, [], Rows),
    case Groups of
        [{_, S, Cs}] when S >= 0.75 -> quality(Cs, Names, HD, Live);
        [{_, S, Cs}, {_, S2, _} | _] when S >= 0.75, S - S2 >= 0.15 -> quality(Cs, Names, HD, Live);
        _ -> undefined
    end.

nums(W) -> lists:usort([X || X <- W, is_num(X)]).

covered(Qw, W) ->
    lists:all(fun(X) -> is_num(X) orelse byte_size(X) < 2 orelse lists:member(X, ?GENERIC) orelse lists:member(X, W)
                            orelse lists:any(fun(Y) -> jaccard(trigrams(X), trigrams(Y)) >= 0.3 end, W) end, Qw).

%% the query holds accented letters: send it as UTF-8
fsql(S) -> unicode:characters_to_binary(?FUZZY_CTE ++ S).

set(Id, Ch, Mode, Src) -> np_db:q("UPDATE streams SET epg_channel_id = $2, epg_auto = $3, epg_source_id = $4, epg_lang = '' WHERE id = $1", [Id, Ch, Mode, Src]).

%% channels waiting for a decision, with the closest guide programmes (searched without the category's tags)
unmatched() ->
    Rows = np_db:rows("SELECT s.id, s.name, s.logo, g.gcat AS category_id, c.name AS category_name, g.gsrc AS epg_source_id, e.name AS source_name "
                      "FROM streams s " ?GUIDE_CAT "JOIN categories c ON c.id = g.gcat JOIN epg_sources e ON e.id = g.gsrc "
                      "WHERE s.epg_auto = 'review' AND s.epg_channel_id = '' ORDER BY c.name, s.name LIMIT 300", []),
    Affs = maps:from_list([{C, cat_affixes(C)} || C <- lists:usort([C || #{<<"category_id">> := C} <- Rows])]),
    Guides = maps:from_list([{S, guide(S)} || S <- lists:usort([S || #{<<"epg_source_id">> := S} <- Rows])]),
    Names = maps:from_list([{Id, Nm} || #{<<"id">> := Id, <<"name">> := Nm} <- np_db:rows("SELECT id, name FROM epg_sources", [])]),
    [begin
         Aff = maps:get(Cat, Affs),
         R#{<<"searched">> => bare(N, Aff), <<"suggestions">> => suggest(N, Aff, maps:get(Src, Guides)), <<"others">> => others(N, Aff, Src, Names)}
     end || R = #{<<"name">> := N, <<"epg_source_id">> := Src, <<"category_id">> := Cat} <- Rows].

%% ---- suggestions: one entry per programme (quality twins merged), several signals ----
guide(Src) ->
    Rows = np_db:rows("SELECT channel_id, display_name, icon FROM epg_channels WHERE source_id = $1", [Src]),
    Progs = lists:foldl(fun(R = #{<<"display_name">> := N}, M) ->
                                case clean(N) of
                                    <<>> -> M;
                                    B -> maps:update_with(B, fun(P = #{rows := L}) -> P#{rows := [R | L]} end,
                                                          #{base => B, words => words(B), tri => trigrams(B), rows => [R]}, M)
                                end
                        end, #{}, Rows),
    Idx = maps:fold(fun(B, #{words := W}, M) ->
                            Keys = lists:usort(W ++ [{init, initials(W)}, {init, initials(distinct(W))}]),
                            lists:foldl(fun(K, A) -> maps:update_with(K, fun(L) -> [B | L] end, [B], A) end, M, Keys)
                    end, #{}, Progs),
    ByChan = maps:from_list([{C, clean(N)} || #{<<"channel_id">> := C, <<"display_name">> := N} <- Rows]),
    #{src => Src, progs => Progs, idx => Idx, by_chan => ByChan}.

suggest(Name, Aff, #{src := Src, progs := Progs, idx := Idx, by_chan := ByChan}) ->
    Q = bare(Name, Aff),
    case words(Q) of
        [] -> [];
        Qw ->
            Qt = trigrams(Q),
            Near = [maps:get(C, ByChan, <<>>) || #{<<"channel_id">> := C} <- np_db:rows(fsql("SELECT channel_id FROM c ORDER BY similarity(n, $2) DESC LIMIT 40"), [Src, Q])],
            Keys = distinct(Qw) ++ [{init, hd(Qw)} || length(Qw) =:= 1] ++ [initials(Qw), initials(distinct(Qw))],
            Cands = lists:usort(Near ++ lists:append([maps:get(K, Idx, []) || K <- Keys])),
            Scored = lists:sort([{-score(Qw, Qt, P), B, P} || B <- Cands, P <- [maps:get(B, Progs, undefined)], P =/= undefined]),
            HD = re:run(Name, "(?i)\\b(hd|fhd|uhd|4k)\\b") =/= nomatch,
            [entry(-S, P, HD) || {S, _, P} <- lists:sublist([X || X = {S, _, _} <- Scored, S =< -0.2], 6)]
    end.

%% close channels of the other imported guides (trigram index, one query per channel), with the guide's name
others(Name, Aff, Src, Names) ->
    Q = bare(Name, Aff),
    case words(Q) of
        [] -> [];
        Qw ->
            Qt = trigrams(Q),
            Rows = np_db:rows("SELECT source_id, channel_id, display_name, icon FROM epg_channels WHERE source_id <> $1 AND lower(display_name) % $2 "
                              "ORDER BY similarity(lower(display_name), $2) DESC LIMIT 40", [Src, Q]),
            Progs = lists:foldl(fun(R = #{<<"source_id">> := S, <<"display_name">> := N}, M) ->
                                        case clean(N) of
                                            <<>> -> M;
                                            B -> maps:update_with({S, B}, fun(P = #{rows := L}) -> P#{rows := [R | L]} end,
                                                                  #{words => words(B), tri => trigrams(B), rows => [R]}, M)
                                        end
                                end, #{}, Rows),
            HD = re:run(Name, "(?i)\\b(hd|fhd|uhd|4k)\\b") =/= nomatch,
            Scored = lists:sort([{-score(Qw, Qt, P), K, P} || {K, P} <- maps:to_list(Progs)]),
            [(entry(-Sc, P, HD))#{<<"source_name">> => maps:get(S, Names, <<>>)} || {Sc, {S, _}, P} <- lists:sublist([X || X = {Sc, _, _} <- Scored, Sc =< -0.5], 4)]
    end.

entry(S, #{rows := L}, HD) ->
    Names = maps:from_list([{C, N} || #{<<"channel_id">> := C, <<"display_name">> := N} <- L]),
    C = quality([C || #{<<"channel_id">> := C} <- L], Names, HD, sets:new([{version, 2}])),
    [R] = [R || R = #{<<"channel_id">> := C1} <- L, C1 =:= C],
    R#{<<"score">> => round(min(S, 1.0) * 100) / 100, <<"twins">> => length(L) - 1}.

score(Qw, Qt, #{words := W, tri := T}) ->
    Tri = jaccard(Qt, T),
    D = distinct(Qw),
    Wt = fun(X) -> case is_num(X) orelse re:run(X, "^(" ?REGIONS ")$") =/= nomatch of true -> 0.3; false -> 1.0 end end,
    Over = case lists:sum([Wt(X) || X <- D]) of
               Z when Z == 0 -> 0.0;
               Tot -> lists:sum([Wt(X) || X <- D, lists:member(X, W)]) / Tot
           end,
    Cont = case contains(Qw, W) of true -> max(0.5, 0.9 - 0.1 * lists:sum([Wt(X) || X <- W -- Qw])); false -> 0.0 end,
    lists:max([Tri, 0.55 * Over + 0.45 * Tri, Cont, acronym(Qw, W)]) - numbers(Qw, W).

contains(Qw, W) -> lists:prefix(Qw, W) orelse (W =/= [] andalso contains(Qw, tl(W))).

%% "TCM" = "Turner Classic Movies (Canada)", "Le Canal Nouvelles" = "LCN"
acronym([T], W) when byte_size(T) >= 2, byte_size(T) =< 6, length(W) >= 2 ->
    I = initials(distinct(W)), A = initials(W),
    case T =:= I orelse T =:= A orelse (byte_size(T) >= 3 andalso binary:longest_common_prefix([T, A]) =:= byte_size(T)) of
        true -> 0.9;
        false -> 0.0
    end;
acronym(Qw, [T]) when length(Qw) >= 2 -> case T =:= initials(Qw) orelse T =:= initials(distinct(Qw)) of true -> 0.9; false -> 0.0 end;
acronym(_, _) -> 0.0.

initials(W) -> << <<C>> || <<C, _/binary>> <- W >>.

distinct(W) -> [X || X <- W, not lists:member(X, ?GENERIC)].

%% "Super Écran 2" is not "Super Écran 3"
numbers(Qw, W) ->
    case {[X || X <- Qw, is_num(X)], [X || X <- W, is_num(X)]} of
        {[], []} -> 0.0;
        {[], _} -> 0.05;
        {_, []} -> 0.1;
        {Nq, Nw} -> case Nq -- Nw of Nq -> 0.35; _ -> 0.0 end
    end.

trigrams(B) ->
    sets:from_list([G || W <- words(B), P <- [<<"  ", W/binary, " ">>], I <- lists:seq(0, byte_size(P) - 3), G <- [binary:part(P, I, 3)]], [{version, 2}]).

jaccard(A, B) ->
    case sets:size(sets:union(A, B)) of
        0 -> 0.0;
        U -> sets:size(sets:intersection(A, B)) / U
    end.

%% guide channels search for the manual picker: accents and punctuation ignored, words in any spacing
search(Src, Q) ->
    Pat = iolist_to_binary(["%", lists:join("%", words(clean(Q))), "%"]),
    Norm = "regexp_replace(translate(lower(display_name), 'àáâäãåéèêëíìîïóòôöõúùûüçñÿ', 'aaaaaaeeeeiiiiooooouuuucny'), '[^a-z0-9+&]+', ' ', 'g')",
    np_db:rows(unicode:characters_to_binary(
                 "SELECT * FROM (SELECT DISTINCT ON (ec.source_id, ec.channel_id) ec.channel_id, ec.source_id, e.name AS source_name, ec.display_name, ec.icon "
                 "FROM epg_channels ec JOIN epg_sources e ON e.id = ec.source_id "
                 "WHERE ($1::bigint = 0 OR ec.source_id = $1) AND (ec.channel_id ILIKE $2 OR " ++ Norm ++ " LIKE $3) ORDER BY ec.source_id, ec.channel_id) x "
                 "ORDER BY length(display_name), display_name LIMIT 40"), [Src, <<"%", Q/binary, "%">>, Pat]).

%% admin decision: a guide channel id (of the given guide, else the category's guide), or none (= keep without guide, stop asking)
assign(Id, <<>>, _) -> np_db:q("UPDATE streams SET epg_channel_id = '', epg_auto = 'none' WHERE id = $1", [Id]), np_cache:bump(), ok;
assign(Id, Ch, Src) ->
    np_db:q("UPDATE streams s SET epg_channel_id = $2, epg_auto = 'manual', epg_lang = '', "
            "epg_source_id = coalesce((SELECT id FROM epg_sources WHERE id = $3), (SELECT c.epg_source_id FROM categories c WHERE c.epg_source_id IS NOT NULL "
            "AND (c.id = s.category_id OR c.id = ANY(s.category_ids)) ORDER BY (c.id = s.category_id) DESC, c.id LIMIT 1)) WHERE id = $1", [Id, Ch, Src]),
    np_cache:bump(), ok.

%% languages a guide channel has programmes in (for the per-channel guide form)
langs(Src, Ch) ->
    [L || #{<<"lang">> := L} <- np_db:rows("SELECT DISTINCT lang FROM epg_programmes WHERE source_id = $1 AND channel_id = $2 AND lang <> '' ORDER BY lang", [Src, Ch])].
