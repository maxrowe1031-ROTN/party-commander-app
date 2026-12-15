// Ollama provider — speaks the OpenAI-compatible chat endpoint so swapping
// to a hosted API later is a config change (base URL + key + model), not a
// rewrite. fetchImpl is injectable for tests.

export function createOllamaProvider({
  baseUrl = 'http://localhost:11434',
  model,
  maxTokens = 2048, // a real run hung on unbounded degenerate generation
  fetchImpl = globalThis.fetch,
} = {}) {
  const root = baseUrl.replace(/\/+$/, '');
  return {
    name: 'ollama',
    model,
    async chat(messages) {
      const response = await fetchImpl(`${root}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages,
          temperature: 0,
          stream: false,
          max_tokens: maxTokens,
        }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`ollama request failed (${response.status}): ${detail}`);
      }
      const data = await response.json();
      if (data.choices?.[0]?.finish_reason === 'length') {
        throw new Error(`the answer was cut off at the length limit (${maxTokens} tokens)`);
      }
      return data.choices?.[0]?.message?.content ?? '';
    },
  };
}
