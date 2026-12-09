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

function segundosAteProximaJanelaANA() {
  const agoraBR = obterAgoraBrasilia(0);
  const minAtual = agoraBR.getUTCMinutes();
  const segAtual = agoraBR.getUTCSeconds();
  const minutoAlvo = 40;

  const minutosRestantes = minAtual < minutoAlvo
    ? minutoAlvo - minAtual
    : 60 - minAtual + minutoAlvo;

  // Garante no mínimo 120s na borda exata da virada e expira logo após o próximo :40
  return Math.max(120, minutosRestantes * 60 - segAtual + 15);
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
      // 4,2s por tentativa (máx. 8,4s no total) para nunca estourar o teto de 10s da Netlify
      return await fetchComTimeout(url, 4200);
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

  const ontem = formatarDataBR(-1);
  const hoje = formatarDataBR(0);

  try {
    // Busca ontem -> hoje direto em 1 única chamada (mais rápido e já traz leitura anterior de madrugada)
    const xml = await consultarAnaPeriodo(codigo, ontem, hoje);

    const temRegistros = xml && xml.includes("DadosHidrometereologicos");
    const temVazaoValida = temRegistros && /<Vazao>\s*[^<\s]+/i.test(xml);

    if (!temVazaoValida) {
      return {
        statusCode: 502,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
          "Netlify-CDN-Cache-Control": "no-store"
        },
        body: "ANA retornou resposta sem medições válidas de vazão"
      };
    }

    // Mantém o resultado na CDN da Netlify durante todo o ciclo :40 vigente
    // Resultado: 100 usuários no mesmo ciclo geram apenas 4 invocações no total (1 por estação)
    const ttlSegundos = segundosAteProximaJanelaANA();

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Netlify-Vary": "query=codigo|ciclo",
        "Netlify-CDN-Cache-Control": `public, s-maxage=${ttlSegundos}, durable`,
        "Cache-Control": "public, max-age=60"
      },
      body: xml
    };
  } catch (err) {
    const msg = err.name === "AbortError" ? "Timeout ANA (>8.4s)" : err.message;
    return {
      statusCode: 502,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
        "Netlify-CDN-Cache-Control": "no-store"
      },
      body: msg
    };
  }
}
