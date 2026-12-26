// The speech legs, both on Cartesia: Ink hears the question and Sonic speaks
// the reply. Each one is a WebSocket.
import Cartesia from "@cartesia/cartesia-js";
import { TTSWS } from "@cartesia/cartesia-js/resources/tts/ws";

const VOICE = "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4"; // Skylar, en-US
const WS_OPEN = 1;

/** A Cartesia client. Runs on a server only: a browser gets an access token. */
export function createSpeechClient(options = {}) {
  return new Cartesia({ apiKey: process.env.CARTESIA_API_KEY, ...options });
}

/**
 * Hears one question. Send raw 16 kHz s16le mono PCM, then call `finish` for
 * the whole transcript. `onPartial` gets the transcript so far, as it grows.
 */
export function listen(client, { onPartial = () => {}, keyterm } = {}) {
  const ws = client.stt.autoFinalize.websocket({
    model: "ink-2",
    encoding: "pcm_s16le",
    sample_rate: 16000,
    ...(keyterm ? { keyterm } : {}),
  });
  const turns = [];
  let open = ""; // the turn that has not ended yet
  let failure = null;
  let closed = false;
  // stream() stops listening for errors when the connection closes. Without
  // this, sending to a closed connection would crash the process.
  ws.on("error", (error) => (failure ??= error));
  const heard = (async () => {
    for await (const event of ws.stream()) {
      if (event.type !== "message") continue;
      const { type, transcript = "" } = event.message;
      if (type === "turn.end") {
        if (transcript.trim()) turns.push(transcript.trim());
        open = "";
      } else if (type === "turn.update" || type === "turn.eager_end") {
        open = transcript.trim();
        onPartial([...turns, open].join(" "));
      }
    }
    closed = true;
  })();
  return {
    sendAudio: (chunk) => ws.sendRaw(chunk),
    async finish() {
      const cutOff = closed; // Cartesia never heard the end of the question
      // Makes the server transcribe what it still holds, then close.
      ws.send({ type: "close" });
      await heard;
      const text = [...turns, open].filter(Boolean).join(" ");
      if (cutOff || (!text && failure)) {
        const reason = failure?.message ?? "the connection closed";
        throw new Error(`Could not hear the question: ${reason}`, { cause: failure });
      }
      return text;
    },
  };
}

/** Speaks replies over one connection that stays open between turns. */
export class Voice {
  #client;
  #ws = null;
  #timeout;
  #socketOptions;

  constructor(client, { timeout = 15_000, socketOptions } = {}) {
    this.#client = client;
    this.#timeout = timeout;
    this.#socketOptions = socketOptions;
  }

  async #connect() {
    // The SDK would reopen a closed socket by itself, but it forgets the
    // context while doing so, and the reply would be silent.
    if (this.#ws?.socket.readyState !== WS_OPEN) {
      // Not client.tts.websocket(): it connects before you can listen for
      // errors, so a refused connection would crash the process.
      const ws = new TTSWS(this.#client, this.#socketOptions);
      ws.on("error", () => {}); // reported below and by receive()
      await ws.connect().catch((error) => {
        throw new Error(`Could not connect to Cartesia: ${error.message}`);
      });
      this.#ws = ws;
    }
    return this.#ws;
  }

  async #start(onAudio) {
    const context = (await this.#connect()).context({
      model_id: "sonic-3.6",
      voice: VOICE,
      language: "en",
      output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: 24000 },
      timeout: this.#timeout,
    });
    const played = (async () => {
      for await (const event of context.receive()) {
        if (event.type === "chunk" && event.audio) onAudio(event.audio);
        if (event.type === "done") return true;
      }
      return false; // the connection dropped
    })().catch((error) => {
      console.error(`tts: ${error.message}`);
      return false;
    });
    return { context, played };
  }

  /**
   * Speaks text while the model is still writing it, and returns the text.
   * Every piece goes into one context, so the reply sounds like one speaker.
   */
  async speak(pieces, onAudio) {
    let text = "";
    let sent = 0;
    let audible = false;
    const hear = (audio) => {
      audible = true;
      onAudio(audio);
    };
    let reply = null;
    for await (const piece of pieces) {
      text += piece;
      if (!text.trim()) continue;
      reply ??= await this.#start(hear);
      await reply.context.push({ transcript: text.slice(sent) });
      sent = text.length;
    }
    if (!reply) return "";
    await reply.context.no_more_inputs();
    if (await reply.played) return text;

    if (audible) throw new Error("The voice was cut off in the middle of a reply");
    // Nothing was heard yet, so it is safe to say the whole reply again.
    this.close();
    reply = await this.#start(hear);
    await reply.context.push({ transcript: text });
    await reply.context.no_more_inputs();
    if (!(await reply.played)) throw new Error("The voice could not speak the reply");
    return text;
  }

  close() {
    this.#ws?.close();
    this.#ws = null;
  }
}
