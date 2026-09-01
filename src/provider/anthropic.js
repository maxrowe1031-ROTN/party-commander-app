// Anthropic provider — the paste-key hosted rung of the model ladder.
// Uses the native Messages API with the documented direct-browser-access
// header. The key arrives per-call from the view (localStorage-held);
// this module never stores it anywhere else.

export function createAnthropicProvider({
  apiKey,
  model,
  baseUrl = 'https://api.anthropic.com',
  maxTokens = 2048,
  fetchImpl = globalThis.fetch,
} = {}) {
  const root = baseUrl.replace(/\/+$/, '');
  return {
    name: 'anthropic',
    model,
    async chat(messages) {
      const system = messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n');
      const turns = messages.filter((m) => m.role !== 'system');

      const response = await fetchImpl(`${root}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature: 0,
          ...(system ? { system } : {}),
          messages: turns,
        }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`anthropic request failed (${response.status}): ${detail}`);
      }
      const data = await response.json();
      return (data.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');
    },
  };
}
