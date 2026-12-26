// Voice: records what the user says, asks the server for the words, and reads Genie's reply aloud.
// The browser's own speech recognition isn't used, because it fails silently in many browsers.
import { $, api } from "./core.js";

const MAX_MS = 15_000;
const PAUSE_MS = 1500; // this much quiet after speech means the user has finished
const LOUD = 0.02; // only decides when to stop by itself: quieter speech is still sent
const LABELS = { listening: "Listening… tap the mic when you're done", thinking: "Writing down what you said…", speaking: "Genie is speaking" };
const PROBLEMS = {
  NotAllowedError: "The microphone is blocked. Click the icon next to the web address, allow the microphone, and try again.",
  NotFoundError: "No microphone found. Plug one in, or type your order.",
  NotReadableError: "Another app is using the microphone. Close it and try again.",
};
let recorder = null;

function show(mode) {
  $("#voice").hidden = !mode;
  $("#voice").dataset.mode = mode ?? "";
  $("#voice span").textContent = LABELS[mode] ?? "";
  $("#mic").setAttribute("aria-pressed", String(mode === "listening"));
  $("#mic").disabled = mode === "thinking";
}

/** Moves the bars with the user's voice, and stops the recording when they finish. */
function followVoice(stream, stop) {
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const started = Date.now();
  let lastLoud = null;
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    const volume = Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length);
    $("#voice").style.setProperty("--level", Math.min(1, volume * 8).toFixed(2));
    if (volume > LOUD) lastLoud = Date.now();
    if (Date.now() - started > MAX_MS || (lastLoud && Date.now() - lastLoud > PAUSE_MS)) stop();
  }, 60);
  return () => { clearInterval(timer); context.close(); };
}

async function record() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (event) => chunks.push(event.data);
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  recorder.start();
  show("listening");
  const unfollow = followVoice(stream, stopRecording);
  await stopped;
  unfollow();
  stream.getTracks().forEach((track) => track.stop()); // turns off the browser's recording light
  return new Blob(chunks, { type: recorder.mimeType });
}
const stopRecording = () => { if (recorder?.state === "recording") recorder.stop(); };

/** onText gets the user's words. onProblem gets a sentence to show them. */
export function setUpVoice({ onText, onProblem }) {
  if (!navigator.mediaDevices || !window.MediaRecorder) return;
  let busy = false;
  $("#mic").hidden = false;
  $("#mic").addEventListener("click", async () => {
    if (busy) return stopRecording();
    busy = true;
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance("")); // iPhones only speak later if speech first starts from a tap
    let text = "";
    try {
      const recording = await record();
      show("thinking");
      ({ text } = await (await api("/api/speech", "POST", recording)).json());
      if (!text) onProblem("I didn't hear anything. Tap the mic and try again, a little louder.");
    } catch (error) {
      onProblem(PROBLEMS[error.name] ?? error.message);
    }
    show(null);
    busy = false;
    if (text) onText(text);
  });
}

export function speak(text) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = /[\u0900-\u097f]/.test(text) ? "hi-IN" : "en-IN";
  utterance.onstart = () => show("speaking");
  utterance.onend = utterance.onerror = () => { if ($("#voice").dataset.mode === "speaking") show(null); };
  speechSynthesis.speak(utterance);
}
