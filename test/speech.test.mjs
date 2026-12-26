// The speech legs, through the real Cartesia SDK. Offline: a local WebSocket
// server stands in for Cartesia.
import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { afterEach, test } from "node:test";
import { WebSocketServer } from "ws";
import { createSpeechClient, listen, Voice } from "../speech.mjs";

let server;
let connections;

/** Starts the stand-in. `onMessage` answers one message on one connection. */
async function cartesia(onMessage) {
  connections = [];
  server = new WebSocketServer({ port: 0 });
  server.on("connection", (socket, request) => {
    const connection = { url: new URL(request.url, "http://x"), messages: [], audio: 0 };
    const number = connections.push(connection);
    const reply = (message) => socket.send(JSON.stringify(message));
    socket.on("message", (data, isBinary) => {
      if (isBinary) return void (connection.audio += data.length);
      const message = JSON.parse(data);
      connection.messages.push(message);
      onMessage(message, { reply, socket, number });
    });
  });
  await once(server, "listening");
  return createSpeechClient({
    apiKey: "test",
    baseURL: `http://127.0.0.1:${server.address().port}`,
  });
}

afterEach(() => {
  for (const socket of server.clients) socket.terminate();
  server.close();
});

// The SDK always asks for wss, so this makes the socket plain.
const socketOptions = {
  createConnection: ({ port }) => net.connect({ port, host: "127.0.0.1" }),
};
const newVoice = (client) => new Voice(client, { timeout: 300, socketOptions });

const chunk = (context_id, text) => ({
  type: "chunk", context_id, data: Buffer.from(text).toString("base64"),
});

/** Speaks each finished context as the bytes of its text. */
function echo(message, { reply }) {
  if (message.transcript) reply(chunk(message.context_id, message.transcript));
  if (!message.continue) reply({ type: "done", context_id: message.context_id });
}

async function* pieces(...parts) {
  yield* parts;
}

async function speak(voice, ...parts) {
  const audio = [];
  const text = await voice.speak(pieces(...parts), (a) => audio.push(Buffer.from(a)));
  return { text, audio: Buffer.concat(audio).toString() };
}

test("listen joins the turns and reports the transcript as it grows", async () => {
  const client = await cartesia((message, { reply, socket }) => {
    if (message.type !== "close") return;
    reply({ type: "turn.start" });
    reply({ type: "turn.update", transcript: "Who manages" });
    reply({ type: "turn.eager_end", transcript: "Who manages Wazoo?" });
    reply({ type: "turn.end", transcript: "Who manages Wazoo?" });
    reply({ type: "turn.start" });
    reply({ type: "turn.update", transcript: "And Worlds?" });
    reply({ type: "turn.end", transcript: "And Worlds?" });
    socket.close(1000);
  });
  const partials = [];
  const question = listen(client, { onPartial: (t) => partials.push(t), keyterm: ["Wazoo"] });
  question.sendAudio(Buffer.alloc(3200));
  assert.equal(await question.finish(), "Who manages Wazoo? And Worlds?");
  assert.deepEqual(partials, [
    "Who manages", "Who manages Wazoo?", "Who manages Wazoo? And Worlds?",
  ]);
  const [{ url, audio }] = connections;
  assert.equal(url.pathname, "/stt/turns/websocket");
  assert.equal(url.searchParams.get("model"), "ink-2");
  assert.equal(url.searchParams.get("encoding"), "pcm_s16le");
  assert.equal(url.searchParams.get("sample_rate"), "16000");
  assert.deepEqual(url.searchParams.getAll("keyterm"), ["Wazoo"]);
  assert.equal(audio, 3200);
});

test("listen keeps a turn that never ended", async () => {
  const client = await cartesia((message, { reply, socket }) => {
    reply({ type: "turn.update", transcript: "Who manages Wazoo" });
    socket.close(1000);
  });
  assert.equal(await listen(client).finish(), "Who manages Wazoo");
});

test("speak sends one reply as one context and keeps the connection", async () => {
  const voice = newVoice(await cartesia(echo));
  const first = await speak(voice, "", "Ethan ", "manages it.");
  assert.deepEqual(first, { text: "Ethan manages it.", audio: "Ethan manages it." });
  await speak(voice, "Yes.");
  voice.close();
  assert.equal(connections.length, 1);
  const contexts = connections[0].messages.map((m) => m.context_id);
  assert.equal(new Set(contexts).size, 2);
  assert.equal(new Set(contexts.slice(0, 3)).size, 1);
  const { model_id, voice: id, language, output_format } = connections[0].messages[0];
  assert.deepEqual({ model_id, id, language, output_format }, {
    model_id: "sonic-3.6",
    id: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4",
    language: "en",
    output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: 24000 },
  });
});

test("speak says nothing when the model wrote nothing", async () => {
  const voice = newVoice(await cartesia(echo));
  assert.equal((await speak(voice, "")).text, "");
  assert.equal(connections.length, 0);
});

test("speak reconnects when the connection closed between replies", async () => {
  const voice = newVoice(await cartesia(echo));
  await speak(voice, "One.");
  for (const socket of server.clients) socket.close();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await speak(voice, "Two.")).audio, "Two.");
  voice.close();
  assert.equal(connections.length, 2);
});

test("speak says the whole reply again when it dropped before any audio", async () => {
  const voice = newVoice(
    await cartesia((message, context) => {
      if (context.number === 1) context.socket.terminate();
      else echo(message, context);
    }),
  );
  assert.equal((await speak(voice, "Ethan ", "manages it.")).audio, "Ethan manages it.");
  voice.close();
});

test("speak fails when a reply was cut off after it started", async () => {
  const voice = newVoice(
    await cartesia((message, { reply, socket }) => {
      if (!message.transcript) return void socket.terminate();
      reply(chunk(message.context_id, message.transcript));
    }),
  );
  await assert.rejects(speak(voice, "Ethan manages it."), /cut off/);
});

test("speak fails when Cartesia refuses twice", async () => {
  const voice = newVoice(
    await cartesia((message, { reply }) =>
      reply({ type: "error", context_id: message.context_id, message: "bad voice" }),
    ),
  );
  await assert.rejects(speak(voice, "Hello."), /could not speak/);
  voice.close();
});

test("speak says why it could not connect", async () => {
  const client = await cartesia(echo);
  server.close();
  await assert.rejects(speak(newVoice(client), "Hello."), /Could not connect to Cartesia: .+/);
});

test("listen fails when it could not connect", async () => {
  const client = await cartesia(echo);
  server.close();
  await assert.rejects(listen(client).finish(), /Could not hear the question: .+/);
});

/** Sends audio until well after the connection has closed. */
async function keepTalking(question) {
  for (let i = 0; i < 5; i++) {
    question.sendAudio(Buffer.alloc(2560));
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("listen says why Cartesia refused, even while audio is still sent", async () => {
  const client = await cartesia(echo);
  server.options.verifyClient = (_, answer) => answer(false, 401);
  const question = listen(client);
  await keepTalking(question);
  await assert.rejects(question.finish(), /Could not hear the question: .*401/);
});

test("listen fails when the connection dropped in the middle of a question", async () => {
  const client = await cartesia(echo);
  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "turn.update", transcript: "Who manages" }));
    setTimeout(() => socket.terminate(), 50);
  });
  const partials = [];
  const question = listen(client, { onPartial: (t) => partials.push(t) });
  await keepTalking(question);
  await assert.rejects(question.finish(), /Could not hear the question/);
  assert.deepEqual(partials, ["Who manages"]);
});
