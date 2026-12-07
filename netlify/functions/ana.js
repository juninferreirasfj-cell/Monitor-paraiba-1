function obterAgoraBrasilia(offsetDias = 0) {
  return new Date(Date.now() - 3 * 3600 * 1000 + offsetDias * 86400 * 1000);
}

function formatarDataBR(offsetDias = 0) {
  const agora = obterAgoraBrasilia(offsetDias);
  const d = String(agora.getUTCDate()).padStart(2, "0");
  const m = String(agora.getUTCMonth() + 1).padStart(2, "0");
  const a = agora.getUTCFullYear();
  return `${d}/${m}/${a}`;
}

// Verifica se o XML já contém a medição da hora atual de Brasília (ex: "2026-12-07 10:")
function dadoEstaAtualizado(xml) {
  const agoraBR = obterAgoraBrasilia(0);
  const ano = agoraBR.getUTCFullYear();
  const mes = String(agoraBR.getUTCMonth() + 1).padStart(2, "0");
  const dia = String(agoraBR.getUTCDate()).padStart(2, "0");
  const horaAtual = String(agoraBR.getUTCHours()).padStart(2, "0");

  const padraoHoraAtual = `${ano}-${mes}-${dia} ${horaAtual}:`;
  return xml.includes(padraoHoraAtual);
}

// Calcula quantos segundos faltam até o próximo minuto :40 no horário de Brasília
function segundosAteProximaJanelaANA() {
  const agoraBR = obterAgoraBrasilia(0);
  const minAtual = agoraBR.getUTCMinutes();
  const segAtual = agoraBR.getUTCSeconds();
  const minutoAlvo = 40;

  const minutosRestantes = minAtual < minutoAlvo
    ? minutoAlvo - minAtual
    : 60 - minAtual + minutoAlvo;

  return Math.max(60, minutosRestantes * 60 - segAtual);
}

async function consultarAnaPeriodo(codigo, dataInicio, dataFim, timeoutMs = 15000) {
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
    let xml = await consultarAnaPeriodo(codigo, hoje, hoje, 15000);

    // Fallback para ontem+hoje na virada da madrugada
    if (!xml || !xml.includes("DadosHidrometereologicos")) {
      const ontem = formatarDataBR(-1);
      xml = await consultarAnaPeriodo(codigo, ontem, hoje, 15000);
    }

    if (!xml || !xml.includes("DadosHidrometereologicos")) {
      return {
        statusCode: 502,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store"
        },
        body: "ANA retornou resposta sem medições"
      };
    }

    // Se a ANA já liberou o dado desta hora, trava o cache até o próximo :40.
    // Se a ANA ainda estiver atrasada, segura por 5 min (300s) para tentar de novo logo.
    const atualizado = dadoEstaAtualizado(xml);
    const ttlSegundos = atualizado ? segundosAteProximaJanelaANA() : 300;

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Netlify-CDN-Cache-Control": `public, s-maxage=${ttlSegundos}, stale-while-revalidate=120, stale-if-error=3600`,
        "Cache-Control": `public, max-age=${Math.min(ttlSegundos, 300)}`
      },
      body: xml
    };
  } catch (err) {
    const msg = err.name === "AbortError" ? "Timeout ANA (>15s)" : err.message;
    return {
      statusCode: 502,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store"
      },
      body: msg
    };
  }
}
