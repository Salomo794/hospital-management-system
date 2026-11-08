const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const {
  generateAssistantReply,
  getAssistantConfig,
  isAssistantConfigured
} = require('../services/aiAssistant');

async function main() {
  if (!isAssistantConfigured()) {
    console.error('General AI is disabled. Set AI_PROVIDER_ENABLED=true in server/.env and try again.');
    process.exitCode = 1;
    return;
  }

  const config = getAssistantConfig();
  console.log(`Provider: ${config.provider}`);
  console.log(`Endpoint: ${config.endpoint}`);
  console.log(`Model: ${config.model}`);
  console.log(`API key: ${config.apiKey ? 'configured' : 'not set'}`);
  console.log('Sending a test message...');

  try {
    const reply = await generateAssistantReply('Reply with exactly: OK');
    console.log(`Reply: ${reply}`);
    console.log('AI assistant is working.');
  } catch (error) {
    console.error(`AI assistant check failed: ${error.message}`);
    if (config.provider === 'ollama') {
      console.error('Make sure Ollama is running (ollama serve) and the model is installed (ollama pull <model>).');
    }
    process.exitCode = 1;
  }
}

main();
