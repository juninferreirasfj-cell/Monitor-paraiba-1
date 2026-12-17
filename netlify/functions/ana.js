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

function obterCicloAlvoBrasilia() {
  const agoraBR = obterAgoraBrasilia(0);
  if (agoraBR.getUTCMinutes() < 45) {
    agoraBR.setUTCHours(agoraBR.getUTCHours() - 1);
  }
  const pad = (n) => String(n).padStart(2, "0");
  return `${agoraBR.getUTCFullYear()}-${pad(agoraBR.getUTCMonth() + 1)}-${pad(agoraBR.getUTCDate())}T${pad(agoraBR.getUTCHours())}:00`;
}

function segundosAteProximaJanelaANA() {
  const agoraBR = obterAgoraBrasilia(0);
  const minAtual = agoraBR.getUTCMinutes();
  const segAtual = agoraBR.getUTCSeconds();
  const minutoAlvo = 45;

  const minutosRestantes = minAtual < minutoAlvo
    ? minutoAlvo - minAtual
    : 60 - minAtual + minutoAlvo;

  // Expira logo após a próxima janela :45 (mínimo de 120s na borda exata)
  return Math.max(120, minutosRestantes * 60 - segAtual + 15);
}

// Verifica se o XML já contém medição igual ou posterior à hora-alvo do ciclo (ex.: "2026-12-10T13:00")
function xmlJaEstaNoCiclo(xml, cicloAlvo) {
  const alvoNorm = String(cicloAlvo || obterCicloAlvoBrasilia()).trim().replace(" ", "T").slice(0, 16);
  const blocos = xml.match(/<DadosHidrometereologicos[\s\S]*?<\/DadosHidrometereologicos>/gi) || [];

  let maiorDataHora = "";
  for (const bloco of blocos) {
    const mData = bloco.match(/<DataHora>\s*([^<\s]+(?:\s+[^<\s]+)?)\s*<\/DataHora>/i);
    const mVazao = bloco.match(/<Vazao>\s*([^<\s]+)\s*<\/Vazao>/i);
    if (!mData || !mVazao) continue;

    const dataNorm = mData[1].trim().replace(" ", "T").slice(0, 16);
    if (dataNorm > maiorDataHora) {
      maiorDataHora = dataNorm;
    }
  }

  return Boolean(maiorDataHora) && maiorDataHora >= alvoNorm;
}

async function fetchComTimeout(url, timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new DOMException("Aborted", "AbortError");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "application/xml, text/xml, */*",
        "Connection": "close"
      }
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const xml = await resp.text();
    const temRegistros = xml && xml.includes("DadosHidrometereologicos");
    const temVazaoValida = temRegistros && /<Vazao>\s*[^<\s]+/i.test(xml);

    if (!temVazaoValida) {
      throw new Error("ANA retornou resposta sem medições válidas de vazão");
    }

    return xml;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

async function consultarAnaPeriodo(codigo, dataInicio, dataFim) {
  const params = `codEstacao=${encodeURIComponent(codigo)}&dataInicio=${dataInicio}&dataFim=${dataFim}`;
  const urls = [
    `https://telemetriaws1.ana.gov.br/ServiceANA.asmx/DadosHidrometeorologicos?${params}`,
    `http://telemetriaws1.ana.gov.br/ServiceANA.asmx/DadosHidrometeorologicos?${params}`
  ];

  const raceController = new AbortController();

  try {
    // Dispara HTTPS e HTTP em paralelo: o primeiro que devolver XML válido vence e cancela o outro
    const xml = await Promise.any(
      urls.map((url) => fetchComTimeout(url, 7500, raceController.signal))
    );
    raceController.abort();
    return xml;
  } catch (err) {
    raceController.abort();
    const erros = err.errors || [];
    const houveTimeout = erros.some((e) => e.name === "AbortError");
    throw new Error(houveTimeout ? "Timeout ANA (>7.5s)" : (erros[0]?.message || "Falha na ANA"));
  }
}

export async function handler(event) {
  const { codigo, ciclo } = event.queryStringParameters || {};
  if (!codigo || !/^\d{5,12}$/.test(String(codigo).trim())) {
    return { statusCode: 400, body: "Código da estação inválido ou ausente" };
  }

  const codigoLimpo = String(codigo).trim();
  const ontem = formatarDataBR(-1);
  const hoje = formatarDataBR(0);

  try {
    const xml = await consultarAnaPeriodo(codigoLimpo, ontem, hoje);
    const atualizadoNoCiclo = xmlJaEstaNoCiclo(xml, ciclo);

    // Se já veio a leitura da hora-alvo, trava na CDN até o próximo :45;
    // Se ainda veio atrasado, guarda por 15 min (900s) para proteger créditos e renovar na hora cheia seguinte.
    const ttlSegundos = atualizadoNoCiclo ? segundosAteProximaJanelaANA() : 900;

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=60, must-revalidate",
        "CDN-Cache-Control": `public, s-maxage=${ttlSegundos}, durable`,
        "Netlify-CDN-Cache-Control": `public, s-maxage=${ttlSegundos}, durable`
      },
      body: xml
    };
  } catch (erro) {
    return {
      statusCode: 502,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store"
      },
      body: erro.message || "Falha ao consultar ANA"
    };
  }
}
