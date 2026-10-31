const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateAssistantReply, isAssistantConfigured, getAssistantConfig } = require('../services/aiAssistant');

const environmentKeys = ['AI_PROVIDER_ENABLED', 'AI_BASE_URL', 'AI_CHAT_COMPLETIONS_URL', 'AI_API_KEY', 'AI_MODEL', 'AI_TIMEOUT_MS'];

function saveEnvironment() {
  return Object.fromEntries(environmentKeys.map(key => [key, process.env[key]]));
}

function restoreEnvironment(previous) {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('general AI is disabled unless explicitly enabled', () => {
  const previous = saveEnvironment();
  try {
    delete process.env.AI_PROVIDER_ENABLED;
    assert.equal(isAssistantConfigured(), false);

    process.env.AI_PROVIDER_ENABLED = 'true';
    assert.equal(isAssistantConfigured(), true);
  } finally {
    restoreEnvironment(previous);
  }
});

test('assistant replies are sent to the configured chat completions endpoint', () => {
  const previous = saveEnvironment();
  try {
    delete process.env.AI_BASE_URL;
    delete process.env.AI_CHAT_COMPLETIONS_URL;
    assert.equal(getAssistantConfig().endpoint, 'https://api.openai.com/v1/chat/completions');

    process.env.AI_BASE_URL = 'https://api.openai.com/v1/';
    assert.equal(getAssistantConfig().endpoint, 'https://api.openai.com/v1/chat/completions');

    process.env.AI_CHAT_COMPLETIONS_URL = 'http://127.0.0.1:11434/v1/chat/completions';
    delete process.env.AI_BASE_URL;
    assert.equal(getAssistantConfig().endpoint, 'http://127.0.0.1:11434/v1/chat/completions');
  } finally {
    restoreEnvironment(previous);
  }
});

test('general replies use the real chat completions provider and include conversational history', async () => {
  const previous = saveEnvironment();
  const previousFetch = global.fetch;
  process.env.AI_PROVIDER_ENABLED = 'true';
  process.env.AI_BASE_URL = 'https://api.openai.com/v1';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_MODEL = 'gpt-4o-mini';
  process.env.AI_TIMEOUT_MS = '60000';

  global.fetch = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    const requestBody = JSON.parse(options.body);
    assert.equal(requestBody.model, 'gpt-4o-mini');
    assert.equal(requestBody.stream, false);
    assert.equal(requestBody.temperature, 0.3);
    assert.equal(requestBody.max_tokens, 1024);
    assert.deepEqual(requestBody.messages.map(item => item.role), ['system', 'user', 'assistant', 'user']);
    assert.equal(requestBody.messages[1].content, 'Help me draft a staff meeting agenda.');
    assert.equal(requestBody.messages[2].content, 'Here is an agenda.');
    assert.equal(requestBody.messages[3].content, 'Make it shorter.');
    assert.match(requestBody.messages[0].content, /Do not diagnose/);
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Here is a concise agenda.' } }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const reply = await generateAssistantReply('Make it shorter.', [
      { role: 'user', content: 'Help me draft a staff meeting agenda.' },
      { role: 'assistant', content: 'Here is an agenda.' }
    ]);
    assert.equal(reply, 'Here is a concise agenda.');
  } finally {
    global.fetch = previousFetch;
    restoreEnvironment(previous);
  }
});
