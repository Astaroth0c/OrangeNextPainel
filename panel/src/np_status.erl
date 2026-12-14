-module(np_status).
-export([page/2]).

%% Página pública de status (/status, sem login): mostra que o painel está no ar,
%% com dados leves do banco e a versão — para o cliente do revendedor conferir o
%% sistema funcionando. Leva a atribuição obrigatória (np_core:stamp), como toda página.

page(Req, Version) ->
    {DbOk, _Lines, Active, Servers} =
        case catch {np_db:val("SELECT count(*)::int FROM lines WHERE enabled", []),
                    np_db:val("SELECT count(*)::int FROM lines WHERE enabled AND (expires_at IS NULL OR expires_at > now())", []),
                    np_db:val("SELECT count(*)::int FROM servers WHERE enabled", [])} of
            {L, A, S} when is_integer(L), is_integer(A), is_integer(S) -> {true, L, A, S};
            _ -> {false, 0, 0, 0}
        end,
    Now = os:system_time(millisecond),
    Up = case catch np_core:telemetry() of
             #{<<"boot_at">> := T} when is_integer(T) -> max(0, (Now - T) div 1000);
             _ -> 0
         end,
    Row = fun(Label, Ok, Value) ->
              Color = case Ok of true -> <<"#4ade80">>; false -> <<"#fb7185">> end,
              Mark = case Ok of true -> <<"✓">>; false -> <<"✕">> end,
              <<"<tr><td>", Label/binary, "</td><td style='color:", Color/binary, "'>", Mark/binary,
                "</td><td>", Value/binary, "</td></tr>">>
          end,
    UpS = np_util:bin(fmt_up(Up)),
    Rows = <<(Row(<<"Painel OrangeNextPainel">>, true, <<"no ar">>))/binary,
             (Row(<<"Banco de dados">>, DbOk, case DbOk of true -> <<"conectado">>; false -> <<"indisponível">> end))/binary,
             (Row(<<"Linhas ativas">>, DbOk, np_util:bin(integer_to_list(Active))))/binary,
             (Row(<<"Servidores">>, DbOk, np_util:bin(integer_to_list(Servers))))/binary,
             (Row(<<"Versão">>, true, Version))/binary,
             (Row(<<"Tempo no ar">>, true, UpS))/binary>>,
    Html = <<"<html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>"
             "<meta name='robots' content='noindex'><title>Status · OrangeNextPainel</title></head>"
             "<body style='background:#0b0f16;color:#e2e8f0;font-family:system-ui,sans-serif;margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh'>"
             "<div style='max-width:420px;width:100%;padding:24px'>"
             "<h1 style='font-size:20px;margin:0 0 4px'>🍊 Status do sistema</h1>"
             "<p style='color:#8b97a8;font-size:13px;margin:0 0 18px'>Serviço monitorado em tempo real pelo painel.</p>"
             "<table style='width:100%;border-collapse:collapse;font-size:14px;background:#131a25;border-radius:12px;overflow:hidden'>"
             "<tr><td style='padding:10px 14px;color:#8b97a8;border-bottom:1px solid #232c3b'>Item</td>"
             "<td style='padding:10px 8px;color:#8b97a8;border-bottom:1px solid #232c3b'>Estado</td>"
             "<td style='padding:10px 14px;color:#8b97a8;border-bottom:1px solid #232c3b'>Detalhe</td></tr>",
             Rows/binary,
             "</table></div></body></html>">>,
    Stamped = np_core:stamp(Html, <<>>),
    Body = case np_core:branding_ok(Stamped) of true -> Stamped; false -> np_core:locked_page() end,
    cowboy_req:reply(200, #{<<"content-type">> => <<"text/html; charset=utf-8">>, <<"cache-control">> => <<"no-store">>}, Body, Req).

fmt_up(S) when S >= 86400 ->
    D = S div 86400, H = (S rem 86400) div 3600,
    integer_to_list(D) ++ "d " ++ integer_to_list(H) ++ "h";
fmt_up(S) when S >= 3600 ->
    H = S div 3600, M = (S rem 3600) div 60,
    integer_to_list(H) ++ "h " ++ integer_to_list(M) ++ "min";
fmt_up(S) when S >= 60 ->
    M = S div 60,
    integer_to_list(M) ++ "min";
fmt_up(S) -> integer_to_list(S) ++ "s".
