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

function dadoEstaAtualizado(xml) {
  const agoraBR = obterAgoraBrasilia(0);
  const ano = agoraBR.getUTCFullYear();
  const mes = String(agoraBR.getUTCMonth() + 1).padStart(2, "0");
  const dia = String(agoraBR.getUTCDate()).padStart(2, "0");
  const horaAtual = String(agoraBR.getUTCHours()).padStart(2, "0");

  const padraoHoraAtual = `${ano}-${mes}-${dia} ${horaAtual}:`;
  return xml.includes(padraoHoraAtual);
}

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

async function fetchComTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "application/xml, text/xml, */*",
        "Connection": "close"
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

async function consultarAnaPeriodo(codigo, dataInicio, dataFim) {
  const params = `codEstacao=${codigo}&dataInicio=${dataInicio}&dataFim=${dataFim}`;
  const urls = [
    `https://telemetriaws1.ana.gov.br/ServiceANA.asmx/DadosHidrometeorologicos?${params}`,
    `http://telemetriaws1.ana.gov.br/ServiceANA.asmx/DadosHidrometeorologicos?${params}`
  ];

  let ultimoErro;
  for (const url of urls) {
    try {
      // Timeout curto (9s) por tentativa para não estourar o limite da Netlify Function
      return await fetchComTimeout(url, 9000);
    } catch (err) {
      ultimoErro = err;
    }
  }
  throw ultimoErro;
}

export async function handler(event) {
  const { codigo } = event.queryStringParameters || {};
  if (!codigo) {
    return { statusCode: 400, body: "Código da estação ausente" };
  }

  const hoje = formatarDataBR(0);

  try {
    let xml = await consultarAnaPeriodo(codigo, hoje, hoje);

    if (!xml || !xml.includes("DadosHidrometereologicos")) {
      const ontem = formatarDataBR(-1);
      xml = await consultarAnaPeriodo(codigo, ontem, hoje);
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
    const msg = err.name === "AbortError" ? "Timeout ANA (>9s x2)" : err.message;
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
