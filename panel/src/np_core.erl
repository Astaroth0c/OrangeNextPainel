-module(np_core).
-export([boot/0, has_key/0, reveal/0, key_len/0, key_equals/1, push_engine/0, rotate/0, telemetry/0,
         mac_hex/2, mac_hex32/2, mag_mac/1, gw_sign/1, gw_pub/0,
         stamp/2, branding_ok/1, locked_page/0]).

%% Núcleo do OrangeNextPainel — implementação própria em Erlang puro (nenhum binário fechado).
%%
%% Criado por interoperabilidade, nunca por engenharia reversa: o contrato de cada função foi
%% levantado exclusivamente do que é observável no código aberto deste repositório e dos seus
%% verificadores — os pontos de chamada no painel (nexpanel_app, np_http, np_util, np_internal,
%% np_cluster, np_lines, np_mag, np_secaudit), o autoteste do instalador (install.sh) e o
%% verificador do motor (streamer/gateway.go). O binário do upstream permanece intocado em
%% panel/core/ e não é mais usado nem distribuído.
%%
%% Contrato implementado:
%%   boot/0           -> ok | {error, no_key}: importa NP_INTERNAL_KEY do ambiente (32-128
%%                       alfanuméricos), sela no cofre local e guarda em memória; sem a variável,
%%                       carrega a chave do cofre selado.
%%   has_key/0        -> boolean()
%%   reveal/0         -> chave binária | {error, no_key}
%%   key_len/0        -> tamanho da chave em bytes (0 sem chave; auditoria: < 32 é fraca)
%%   key_equals/1     -> comparação em tempo constante com a chave interna
%%   push_engine/0    -> entrega a chave ao motor local (POST /set_internal_key no ctrl loopback)
%%   mac_hex/2        -> HMAC-SHA256 em hex minúsculo; primeira chave vazia (<<>>) usa a interna
%%   mac_hex32/2      -> primeiros 32 caracteres de mac_hex/2
%%   mag_mac/1        -> HMAC-SHA256 bruto (32 bytes) com a chave interna (handshake MAG)
%%   gw_sign/1, gw_pub/0 -> par Ed25519 determinístico derivado da chave interna (np_ed25519,
%%                       Erlang puro, RFC 8032); a assinatura é verificada pelo gateway do motor
%%                       (streamer/gateway.go, ed25519 padrão)
%%   stamp/2, branding_ok/1, locked_page/0 -> HTML: injeção do window.NP_CODE e da atribuição
%%                       obrigatória "Powered by NexPanel" (AGPL-3.0, nunca removível)

-define(KEY_T, {np_core, key}).
-define(GW_T, {np_core, gw_keys}).
-define(SEALED, "/var/lib/nexpanel/np_core.sealed").
-define(GW_SEED_MSG, <<"orangenext-gw-seed-v1">>).
-define(ATTR, <<"<div id=\"np-powered-by\" style=\"position:fixed;bottom:4px;right:10px;z-index:9999;font:11px/1.5 system-ui,sans-serif;opacity:.55\">Powered by <a href=\"https://github.com/Mightyjay396/nexpanel\" target=\"_blank\" rel=\"noopener\" style=\"color:inherit\">NexPanel</a></div>">>).

%% ---- chave interna ----

boot() ->
    case has_key() of
        true -> ok;
        false ->
            K = case key_from_env() of
                    undefined -> key_from_sealed();
                    EnvK -> EnvK
                end,
            case valid_key(K) of
                true -> persistent_term:put(?KEY_T, K), seal(K), _ = boot_at(), ok;
                false -> {error, bad_key}
            end
    end.

has_key() -> is_binary(key()).

reveal() -> case key() of undefined -> {error, no_key}; K -> K end.

key_len() -> case key() of undefined -> 0; K -> byte_size(K) end.

%% comparação em tempo constante (hash de ambos os lados)
key_equals(K) when is_binary(K), byte_size(K) > 0 ->
    case key() of
        undefined -> false;
        Ours -> crypto:hash_equals(crypto:hash(sha256, K), crypto:hash(sha256, Ours))
    end;
key_equals(_) -> false.

key_from_env() ->
    case os:getenv("NP_INTERNAL_KEY") of
        false -> undefined;
        S -> list_to_binary(S)
    end.

key_from_sealed() ->
    case file:read_file(sealed_path()) of
        {ok, K} when byte_size(K) > 0 -> K;
        _ -> undefined
    end.

sealed_path() ->
    case os:getenv("NP_CORE_SEALED") of
        false -> ?SEALED;
        P -> list_to_binary(P)
    end.

valid_key(K) when is_binary(K) ->
    re:run(K, "^[A-Za-z0-9]{32,128}$", [{capture, none}]) =:= match;
valid_key(_) -> false.

%% cofre selado: a única cópia da chave na máquina quando a variável sai do ambiente
seal(K) ->
    P = sealed_path(),
    _ = file:write_file(P, K, [raw]),
    _ = file:change_mode(P, 8#600),
    ok.

key() -> persistent_term:get(?KEY_T, undefined).

key_or_err() -> case key() of undefined -> erlang:error(no_key); K -> K end.

%% ---- primitivas de MAC ----

mac_hex(Key0, M) when is_binary(Key0), is_binary(M) ->
    Base = case Key0 of <<>> -> key_or_err(); K -> K end,
    bump(1),
    binary:encode_hex(crypto:mac(hmac, sha256, Base, M), lowercase);
mac_hex(_, _) -> erlang:error(badarg).

mac_hex32(Key0, M) -> binary:part(mac_hex(Key0, M), 0, 32).

mag_mac(IoList) when is_list(IoList) orelse is_binary(IoList) ->
    bump(1),
    crypto:mac(hmac, sha256, key_or_err(), iolist_to_binary(IoList));
mag_mac(_) -> erlang:error(badarg).

%% ---- assinatura do gateway (Ed25519 determinístico, verificado pelo motor) ----

gw_sign(P) when is_binary(P) ->
    {_, Seed} = gw_keys(),
    bump(2),
    np_ed25519:sign(Seed, P);
gw_sign(_) -> erlang:error(badarg).

gw_pub() ->
    {Pub, _} = gw_keys(),
    Pub.

gw_keys() ->
    case persistent_term:get(?GW_T, undefined) of
        undefined ->
            Seed = crypto:mac(hmac, sha256, key_or_err(), ?GW_SEED_MSG),
            Pub = np_ed25519:pub_from_seed(Seed),
            persistent_term:put(?GW_T, {Pub, Seed}),
            {Pub, Seed};
        KV -> KV
    end.

%% ---- entrega da chave ao motor local (ctrl loopback do motor, ver main.go /set_internal_key) ----

push_engine() ->
    Key = key_or_err(),
    application:ensure_all_started(inets),
    Addr = case os:getenv("NP_CTRL_ADDR") of false -> "127.0.0.1:25501"; A -> A end,
    case string:split(Addr, ":", trailing) of
        [Host, PortS] ->
            Url = "http://" ++ Host ++ ":" ++ PortS ++ "/set_internal_key",
            JsonBin = iolist_to_binary(json:encode(#{<<"key">> => Key})),
            Body = binary_to_list(JsonBin),
            case httpc:request(post, {Url, [], "application/json", Body}, [{timeout, 5000}], []) of
                {ok, {{_, 200, _}, _, _}} -> ok;
                _ -> {error, engine}
            end;
        _ -> {error, ctrl_addr}
    end.

%% rotação da chave interna: nova chave aleatória (64 alfanuméricos), sela no cofre,
%% atualiza a memória e entrega ao motor local. Os motores remotos recebem a chave nova
%% pelo fluxo normal de sincronização do cluster; MAG e tokens antigos se refazem na
%% próxima sessão. Uso: ação do admin (Sistema), quando houver suspeita de exposição.
rotate() ->
    Alnum = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    New = << <<(lists:nth(B rem 62 + 1, Alnum))>> || <<B>> <= crypto:strong_rand_bytes(64) >>,
    persistent_term:put(?KEY_T, New),
    persistent_term:erase(?GW_T),
    seal(New),
    push_engine().

%% telemetria do núcleo: contadores de uso desde o boot (painel > Visão Geral > Saúde do núcleo)
telemetry() ->
    #{<<"boot_at">> => boot_at(), <<"key_len">> => key_len(), <<"has_key">> => has_key(),
      <<"gw_signs">> => cnt(2), <<"macs">> => cnt(1), <<"stamps">> => cnt(3)}.

boot_at() ->
    case persistent_term:get({np_core, boot_at}, undefined) of
        undefined ->
            T = os:system_time(millisecond),
            persistent_term:put({np_core, boot_at}, T),
            T;
        T -> T
    end.

-define(CNT_T, {np_core, counters}).
-define(CNT_N, 8).

%% índices: 1 = macs, 2 = gw_signs, 3 = stamps
cnt(I) -> counters:get(cnt_ref(), I).

cnt_ref() ->
    case persistent_term:get(?CNT_T, undefined) of
        undefined ->
            case catch counters:new(?CNT_N, [write_concurrency]) of
                R when is_reference(R) -> persistent_term:put(?CNT_T, R), R;
                _ -> R2 = counters:new(?CNT_N, []), persistent_term:put(?CNT_T, R2), R2
            end;
        R -> R
    end.

bump(I) -> counters:add(cnt_ref(), I, 1).

%% ---- páginas ----

%% injeta o código de acesso (window.NP_CODE, antes de qualquer script da SPA) e a
%% atribuição obrigatória (antes de </body>), sem quebrar páginas sem </head>/</body>
stamp(Html, Code) when is_binary(Html) ->
    bump(3),
    H1 = case clean_code(Code) of
             <<>> -> Html;
             C ->
                 Script = <<"<script>window.NP_CODE=\"", C/binary, "\";</script>">>,
                 case insert_before(Html, <<"</head>">>, Script) of
                     nomatch -> <<Script/binary, Html/binary>>;
                     H -> H
                 end
         end,
    case insert_before(H1, <<"</body>">>, ?ATTR) of
        nomatch -> <<H1/binary, ?ATTR/binary>>;
        H2 -> H2
    end.

branding_ok(Html) when is_binary(Html) ->
    binary:match(Html, <<"np-powered-by">>) =/= nomatch;
branding_ok(_) -> false.

locked_page() ->
    Body = <<"<div style=\"text-align:center\"><h1 style=\"margin:0 0 8px\">Painel bloqueado</h1>"
             "<p style=\"color:#8b97a8;margin:0\">A atribuição obrigatória do painel foi removida desta página.</p>"
             "<p style=\"color:#8b97a8;margin:8px 0 0\">Restaure a atribuição \"Powered by NexPanel\" para desbloquear — nada foi alterado nos dados nem no streaming.</p></div>">>,
    <<"<html><head><meta charset=\"utf-8\"><title>OrangeNextPainel</title></head>"
      "<body style=\"background:#0b0f16;color:#e2e8f0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0\">",
      Body/binary, ?ATTR/binary, "</body></html>">>.

%% ---- helpers ----

clean_code(C) when is_binary(C) ->
    Keep = << <<X>> || <<X>> <= C,
                       (X >= $a andalso X =< $z) orelse (X >= $A andalso X =< $Z)
                   orelse (X >= $0 andalso X =< $9) orelse X =:= $- orelse X =:= $_ >>,
    case byte_size(Keep) > 64 of
        true -> binary:part(Keep, 0, 64);
        false -> Keep
    end;
clean_code(_) -> <<>>.

insert_before(H, Mark, Ins) ->
    case binary:match(H, Mark) of
        nomatch -> nomatch;
        {Pos, Len} ->
            <<Pre:Pos/binary, _:Len/binary, Post/binary>> = H,
            <<Pre/binary, Ins/binary, Mark/binary, Post/binary>>
    end.
