export async function handler(event) {
  const { codigo, inicio, fim } = event.queryStringParameters || {};

  if (!codigo || !inicio || !fim) {
    return {
      statusCode: 400,
      body: "Parâmetros ausentes"
    };
  }

  const urlAna = `http://telemetriaws1.ana.gov.br/ServiceANA.asmx/DadosHidrometeorologicos?codEstacao=${codigo}&dataInicio=${inicio}&dataFim=${fim}`;

  try {
    const response = await fetch(urlAna, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
      }
    });

    if (!response.ok) {
      return {
        statusCode: response.status,
        body: `Erro HTTP da ANA: ${response.status}`
      };
    }

    const xml = await response.text();

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Access-Control-Allow-Origin": "*"
      },
      body: xml
    };
  } catch (err) {
    return {
      statusCode: 500,
      body: `Erro interno: ${err.message}`
    };
  }
}