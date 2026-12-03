function formatarDataBR(offsetDias = 0) {
  // Ajusta para o fuso de Brasília (UTC-3)
  const agora = new Date(Date.now() - 3 * 3600 * 1000 + offsetDias * 86400 * 1000);
  const d = String(agora.getUTCDate()).padStart(2, "0");
  const m = String(agora.getUTCMonth() + 1).padStart(2, "0");
  const a = agora.getUTCFullYear();
  return `${d}/${m}/${a}`;
}

async function consultarAnaPeriodo(codigo, dataInicio, dataFim, timeoutMs = 12000) {
  const url = `http://telemetriaws1.ana.gov.br/ServiceANA.asmx/DadosHidrometeorologicos?codEstacao=${codigo}&dataInicio=${dataInicio}&dataFim=${dataFim}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "Accept": "application/xml, text/xml, */*"
      }
    });
    clearTimeout(timer);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

export async function handler(event) {
  const { codigo } = event.queryStringParameters || {};
  if (!codigo) {
    return { statusCode: 400, body: "Código da estação ausente" };
  }

  const hoje = formatarDataBR(0);

  try {
    // 1ª tentativa: busca apenas o dia de HOJE (muito mais leve e rápido na ANA)
    let xml = await consultarAnaPeriodo(codigo, hoje, hoje, 12000);

    // Se hoje ainda não tiver registros (ex: logo após 00h), busca ontem + hoje
    if (!xml || !xml.includes("DadosHidrometereologicos")) {
      const ontem = formatarDataBR(-1);
      xml = await consultarAnaPeriodo(codigo, ontem, hoje, 12000);
    }

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=60, s-maxage=180"
      },
      body: xml
    };
  } catch (err) {
    const msg = err.name === "AbortError" ? "Timeout ANA (>12s)" : err.message;
    return {
      statusCode: 502,
      headers: { "Access-Control-Allow-Origin": "*" },
      body: msg
    };
  }
}
