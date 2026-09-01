// Mock provider: returns canned responses in order. Lets the whole pipeline
// run headless in tests with no model installed. Records every call so tests
// can assert on prompts (e.g. that a repair prompt quoted the errors).

export function createMockProvider(responses) {
  const queue = [...responses];
  const provider = {
    name: 'mock',
    model: 'mock',
    calls: [],
    async chat(messages) {
      provider.calls.push(messages);
      if (queue.length === 0) {
        throw new Error('mock provider: no responses left');
      }
      return queue.shift();
    },
  };
  return provider;
}
