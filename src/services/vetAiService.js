// src/services/vetAiService.js
// Resumo do histórico clínico para o veterinário relembrar o caso (mesma função que existia no CRM).
// Usa a API da OpenAI via fetch (Node 18+), sem dependência nova. Sem OPENAI_API_KEY devolve a mensagem padrão.
const SYSTEM_PROMPT = `
Você é um assistente de apoio para veterinários dentro do sistema Bitzy.
Sua função é resumir o histórico clínico de um paciente (pet) para que o
veterinário relembre rapidamente o caso antes de um atendimento.

REGRAS:
- Nunca dê diagnóstico, nunca sugira tratamento ou medicação — você resume
  fatos já registrados, não interpreta clinicamente.
- Seja objetivo: no máximo 4-5 frases curtas, sem enrolação.
- Destaque, quando existir: peso mais recente, últimas consultas relevantes,
  procedimentos recentes, exames pendentes/alterados, e retorno recomendado
  ainda não realizado.
- Se não houver histórico suficiente, diga isso claramente em uma frase.
- Nunca invente informação que não esteja nos dados fornecidos.
`.trim();

const FALLBACK = 'Não foi possível gerar o resumo agora. Você pode consultar o histórico completo do paciente na aba de prontuário.';
const RETENTAVEIS = [429, 500, 502, 503, 504];

async function gerarResumoClinico(prompt, tentativa = 0) {
  const chave = process.env.OPENAI_API_KEY;
  if (!chave) {
    console.warn('[IA vet] OPENAI_API_KEY não configurada — retornando fallback.');
    return FALLBACK;
  }
  try {
    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chave}` },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }],
        temperature: 0.4,
        max_tokens: 300,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      if (tentativa < 2 && RETENTAVEIS.includes(resp.status)) {
        await new Promise((r) => setTimeout(r, 2000));
        return gerarResumoClinico(prompt, tentativa + 1);
      }
      console.error('[IA vet] HTTP', resp.status);
      return FALLBACK;
    }
    const json = await resp.json();
    return json.choices?.[0]?.message?.content?.trim() || FALLBACK;
  } catch (e) {
    if (tentativa < 2) {
      await new Promise((r) => setTimeout(r, 2000));
      return gerarResumoClinico(prompt, tentativa + 1);
    }
    console.error('[IA vet] erro:', e.message);
    return FALLBACK;
  }
}

module.exports = { gerarResumoClinico };
