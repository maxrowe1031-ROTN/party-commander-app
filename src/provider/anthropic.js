// Anthropic provider — the paste-key hosted rung of the model ladder.
// Uses the native Messages API with the documented direct-browser-access
// header. The key arrives per-call from the view (localStorage-held);
// this module never stores it anywhere else.

export function createAnthropicProvider({
  apiKey,
  model,
  baseUrl = 'https://api.anthropic.com',
  // An entry with many sessions and people can need a long answer; a
  // 2048 cap cut one off in a real run. Only tokens used are billed.
  maxTokens = 8192,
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
      if (data.stop_reason === 'max_tokens') {
        throw new Error(`the answer was cut off at the length limit (${maxTokens} tokens)`);
      }
      return (data.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');
    },
  };
}
