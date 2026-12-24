// One streaming call to a chat model. Works with Workers AI (no key) or any OpenAI-compatible API (Gemini, Groq, OpenRouter).

export type LlmEnv = { AI: Ai; LLM_MODEL: string; LLM_BASE_URL: string; LLM_API_KEY?: string; LLM_PRICE_IN: string; LLM_PRICE_OUT: string };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type Usage = { prompt_tokens: number; completion_tokens: number };

async function openStream(env: LlmEnv, messages: Message[], tools: object[]): Promise<ReadableStream<Uint8Array>> {
  const input = { messages, tools, stream: true, stream_options: { include_usage: true }, temperature: 0.2, max_completion_tokens: 2000 };
  if (!env.LLM_API_KEY) {
    // Long hidden reasoning made replies take 10 to 40 seconds and didn't improve them.
    const quick = { ...input, reasoning_effort: "low", chat_template_kwargs: { enable_thinking: false } };
    return (await env.AI.run(env.LLM_MODEL as any, quick as any)) as unknown as ReadableStream<Uint8Array>;
  }
  const response = await fetch(`${env.LLM_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.LLM_API_KEY}` },
    body: JSON.stringify({ model: env.LLM_MODEL, ...input }),
  });
  if (!response.ok || !response.body) throw new Error(`LLM returned ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.body;
}

/** Yields text as it arrives, then returns the complete message. Tool calls arrive in pieces and are joined by index. */
export async function* callModel(env: LlmEnv, messages: Message[], tools: object[]):
  AsyncGenerator<string, { content: string; toolCalls: ToolCall[]; usage: Usage }> {
  const stream = await openStream(env, messages, tools);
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
  return { content, toolCalls: toolCalls.filter(Boolean), usage };
}
