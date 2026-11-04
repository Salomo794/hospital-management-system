const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';
const SYSTEM_PROMPT = [
  'You are a helpful general-purpose assistant inside a hospital management system.',
  'Help with general questions, writing, explanations, and non-clinical administrative work. Keep answers concise.',
  'Use the conversation history to understand references and follow-up questions. Answer directly and naturally.',
  'Do not diagnose, interpret test results, recommend treatments, medicines, doses, or triage.',
  'Do not claim to access or change hospital records; no records are provided to you.',
  'Do not ask for patient identifiers or sensitive health information.',
  'For individual medical questions, direct the user to a licensed clinician. For emergencies, advise contacting local emergency services.'
].join(' ');

function isAssistantConfigured() {
  return process.env.AI_PROVIDER_ENABLED === 'true';
}

function getAssistantConfig() {
  const configured = process.env.AI_BASE_URL || process.env.AI_CHAT_COMPLETIONS_URL || DEFAULT_BASE_URL;
  const baseUrl = String(configured).replace(/\/+$/, '');
  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
  const model = process.env.AI_MODEL || DEFAULT_MODEL;
  const timeoutMs = Math.max(1000, Math.min(Number(process.env.AI_TIMEOUT_MS) || 60000, 120000));
  const apiKey = process.env.AI_API_KEY;
  return { endpoint, model, timeoutMs, apiKey };
}

async function generateAssistantReply(message, history = []) {
  if (!isAssistantConfigured()) return null;

  const { endpoint, model, timeoutMs, apiKey } = getAssistantConfig();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          ...history.map(({ role, content }) => ({ role, content })),
          { role: 'user', content: message }
        ],
        stream: false,
        temperature: 0.3,
        max_tokens: 1024
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      let detail = '';
      try {
        const errorBody = await response.json();
        detail = errorBody?.error?.message ? `: ${errorBody.error.message}` : '';
      } catch (_) {
        detail = '';
      }
      throw new Error(`AI assistant provider returned HTTP ${response.status}${detail}`);
    }

    const result = await response.json();
    const reply = result.choices?.[0]?.message?.content;
    if (typeof reply !== 'string' || !reply.trim()) {
      throw new Error('AI assistant provider returned an empty response');
    }
    return reply.trim();
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('AI assistant request timed out');
    if (error.message.startsWith('AI assistant provider returned')) throw error;
    throw new Error('Could not reach the AI assistant provider');
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { generateAssistantReply, isAssistantConfigured, getAssistantConfig };
