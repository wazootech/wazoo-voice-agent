// What the model is told when the world can't be reached. Offline: the client
// gets a fake fetch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRecallTools } from "@wazootech/tools";
import { createWorldClient, hostedWorld } from "../world.mjs";

const json = (status, body) => () =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const LOOKUPS = {
  searchWorld: { query: "ethan" },
  executeSparql: { query: "SELECT ?s WHERE { ?s ?p ?o } LIMIT 1" },
};

function run(name, reply) {
  const client = createWorldClient({ auth: "t", fetch: async () => reply() });
  const tools = createRecallTools({ client: hostedWorld(client, "w_1") });
  return tools[name].execute(LOOKUPS[name], { toolCallId: "1", messages: [] });
}

for (const name of Object.keys(LOOKUPS)) {
  test(`${name} tells the model that a request failed`, async () => {
    const failures = [
      [json(404, { error: { code: "NOT_FOUND", message: "No world" } }), /404: No world/],
      [() => new Response("oops", { status: 500 }), /500: oops/],
      [() => new Response(null, { status: 503 }), /answered 503/],
      [() => { throw new TypeError("fetch failed"); }, /could not be reached: fetch failed/],
    ];
    for (const [reply, reason] of failures) {
      const result = await run(name, reply);
      assert.equal(result.success, false);
      assert.match(result.error, reason);
    }
  });

  test(`${name} still says success when nothing was found`, async () => {
    const result = await run(name, json(200, { results: [] }));
    assert.equal(result.success, true);
  });
}
