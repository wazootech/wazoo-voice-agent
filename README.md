# wazoo-voice-agent

A voice agent that answers from a Wazoo world. Cartesia Ink 2 turns your speech
into text, and a retrieval pre-pass searches the world while you are still
speaking. OpenAI then streams an answer, and Cartesia Sonic 3.6 speaks it. If
keyword retrieval finds nothing, it falls back to a tool loop with
`@wazootech/tools`.

It holds one TTS connection across turns and keeps the last three exchanges in
context, so follow-ups like "And what does he manage?" resolve the pronoun
against its own previous answer.

## Run

```sh
npm install
export CARTESIA_API_KEY=...     # speech to text and text to speech
export OPENAI_API_KEY=...       # the answering model; needs write access to Responses
export WORLDS_TOKEN=wzw_...     # world token (mint from api.wazoo.dev)
export WORLD_ID=w_...           # the world to recall from

node voice-agent.mjs question.pcm [question2.pcm ...]
```

Each input file is one turn of raw 16 kHz s16le mono PCM, in order. The agent
writes the reply to `answer.pcm` (24 kHz s16le mono). To listen:

```sh
ffmpeg -f s16le -ar 24000 -ac 1 -i answer.pcm answer.wav
```

With a mic, feed the capture stream through the same path (see
[the guide](https://docs.wazoo.dev/guides/voice-agent) for the browser and
mic variants).

## How it stays fast

The pipeline is retrieve-then-speak rather than answer-then-speak:

- While the user is still talking, partial STT transcripts of four or more
  words already kick off keyword retrieval in parallel.
- Search runs one query per meaningful token (three max, stopwords stripped)
  and merges subjects, then one batched SPARQL query fetches all hits.
- The answer goes to Cartesia while OpenAI is still writing it, so playback
  can start before the answer is complete. The tool loop only runs when
  retrieval came up empty.
- If the TTS connection drops between replies, or before a reply is heard, it
  reconnects and speaks the whole reply.

Search is the slowest part: against a hosted world with keyword-only recall, a
call took 0.7 to 8 seconds. Enabling hybrid recall (embeddings) shortens it.

## Seed the demo world

`scripts/seed.mjs` loads a five-project demo graph (Ethan Davidson managing
Wazoo, Worlds, docs.wazoo.dev, the SPARQL engine, and Wazoo Memorybench) into
the world `WORLD_ID` points at, then reindexes. It is idempotent.

```sh
node scripts/seed.mjs
```

## Notes

- Keyword-only recall matches literal substrings, so pronoun-only follow-ups
  can miss and fall back to the slower tool loop. Swapping `retrieve()` for a
  hybrid (embeddings) query fixes that once your world has embeddings enabled.
- The `answerStream` prompt keeps answers grounded in the fetched facts and
  refuses to name things the facts do not state.
