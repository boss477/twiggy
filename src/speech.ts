// Turns a recording from the microphone into text with Whisper, a small speech model on Workers AI. It is not stored.
import { RuleError } from "./rules";

const MAX_BYTES = 2_000_000; // the page stops recording after 15 seconds, which is far smaller

export async function transcribe(ai: Ai, audio: ArrayBuffer): Promise<string> {
  if (audio.byteLength === 0 || audio.byteLength > MAX_BYTES) throw new RuleError("BAD_AUDIO", "Send a recording of up to 15 seconds.");
  const listen = () => ai.run("@cf/openai/whisper-large-v3-turbo", {
    audio: Buffer.from(audio).toString("base64"),
    vad_filter: true, // skips silence, where Whisper tends to invent words
    initial_prompt: "Masala dosa, idli, biryani, paneer, thali, under ₹300.", // helps it spell dish names
  }).catch((error) => {
    console.error("speech failed:", String(error));
    throw new RuleError("SPEECH_FAILED", "I couldn't make that out. Try again, or type your order.");
  });
  const { text } = await listen().catch(listen); // the model sometimes refuses one request and accepts the next
  return text.trim();
}
