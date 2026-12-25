// One streaming call to a chat model. The main model is any OpenAI-compatible API. Workers AI is the backup, and needs no key.

export type LlmEnv = {
  AI: Ai; LLM_API_KEY?: string; LLM_BASE_URL: string; LLM_MODEL: string; LLM_PRICE_IN: string; LLM_PRICE_OUT: string;
  BACKUP_MODEL: string; BACKUP_PRICE_IN: string; BACKUP_PRICE_OUT: string;
};
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
type Reply = { content: string; toolCalls: ToolCall[]; usage: Usage; model: string; cost: number };
export type Usage = { prompt_tokens: number; completion_tokens: number };

type Stream = ReadableStream<Uint8Array>;
type Provider = { model: string; priceIn: number; priceOut: number; open: (input: object) => Promise<Stream> };

const START_TIMEOUT_MS = 15_000; // some hosted models accept a request and then hang

/** The models to try, in order. */
function providers(env: LlmEnv): Provider[] {
  const backup: Provider = {
    model: env.BACKUP_MODEL, priceIn: Number(env.BACKUP_PRICE_IN), priceOut: Number(env.BACKUP_PRICE_OUT),
    open: async (input) => (await env.AI.run(env.BACKUP_MODEL as any, { ...input, ...NO_THINKING } as any)) as unknown as Stream,
  };
  if (!env.LLM_API_KEY) return [backup];
  const main = env.LLM_MODEL.split(",").map((model): Provider => ({
    model, priceIn: Number(env.LLM_PRICE_IN), priceOut: Number(env.LLM_PRICE_OUT),
    open: async (input) => {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), START_TIMEOUT_MS);
      const response = await fetch(`${env.LLM_BASE_URL}/chat/completions`, {
        method: "POST", signal: abort.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.LLM_API_KEY}` },
        body: JSON.stringify({ model, ...input, ...(env.LLM_BASE_URL.includes("nvidia") && NO_THINKING) }),
      }).finally(() => clearTimeout(timer)); // only limits the wait for a first answer, not the whole reply
      if (!response.ok || !response.body) throw new Error(`${model} returned ${response.status}: ${(await response.text()).slice(0, 300)}`);
      return response.body;
    },
  }));
  return [...main, backup];
}

// Long hidden reasoning made replies take 10 to 40 seconds and didn't improve them.
const NO_THINKING = { chat_template_kwargs: { enable_thinking: false } };

/**
 * Yields text as it arrives, then returns the complete message.
 * If a provider fails before any text was shown, at the start or halfway, the next one gets the same request.
 */
export async function* callModel(env: LlmEnv, messages: Message[], tools: object[]): AsyncGenerator<string, Reply> {
  const input = { messages, tools, stream: true, stream_options: { include_usage: true }, temperature: 0.2, max_completion_tokens: 2000 };
  let lastError: unknown;
  for (const provider of providers(env)) {
    let shown = false;
    try {
      const reply = readReply(await provider.open(input), provider);
      let next = await reply.next();
      for (; !next.done; next = await reply.next()) {
        shown = true;
        yield next.value;
      }
      return next.value;
    } catch (error) {
      console.error(`${provider.model} failed:`, String(error));
      if (shown) throw error; // starting again would show the user two half answers
      lastError = error;
    }
  }
  throw lastError;
}

/** Reads one streamed reply. Tool calls arrive in pieces and are joined by index. */
async function* readReply(stream: Stream, provider: Provider): AsyncGenerator<string, Reply> {
  let content = "";
  let usage: Usage = { prompt_tokens: 0, completion_tokens: 0 };
  const toolCalls: ToolCall[] = [];
  let buffer = "";

  for await (const text of stream.pipeThrough(new TextDecoderStream() as any) as unknown as AsyncIterable<string>) {
    buffer += text;
    const lines = buffer.split("\n");
    buffer = lines.pop()!; // the last line may be incomplete
    for (const line of lines) {
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
      const chunk = JSON.parse(line.slice(5));
      if (chunk.error) throw new Error(JSON.stringify(chunk.error).slice(0, 300));
      if (chunk.usage) usage = chunk.usage; // the final chunk holds the totals
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        content += delta.content;
        yield delta.content;
      }
      for (const part of delta?.tool_calls ?? []) {
        const call = (toolCalls[part.index ?? 0] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name = part.function.name;
        if (part.function?.arguments) call.function.arguments += part.function.arguments;
      }
    }
  }
  const cost = (usage.prompt_tokens * provider.priceIn + usage.completion_tokens * provider.priceOut) / 1e6;
  return { content, toolCalls: toolCalls.filter(Boolean), usage, model: provider.model, cost };
}
