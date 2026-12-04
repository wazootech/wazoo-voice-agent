// The hosted world. The client reports a failed request in its result and
// doesn't throw, so an ignored result makes an outage look like an empty world.
import { createClient, searchWorld, sparqlWorld } from "@wazootech/worlds-client";

/** The data of a worlds-client call. Throws when the call failed. */
export function dataOf({ data, error, response }) {
  if (error === undefined && response?.ok) return data;
  const reason =
    error?.error?.message ?? error?.message ?? (typeof error === "string" ? error : "");
  const status = response ? `answered ${response.status}` : "could not be reached";
  throw new Error(`The world ${status}${reason ? `: ${reason}` : ""}`);
}

export function createWorldClient(options = {}) {
  return createClient({
    baseUrl: "https://data.wazoo.dev",
    auth: process.env.WORLDS_TOKEN,
    ...options,
  });
}

/** The two lookups that the recall tools need. */
export function hostedWorld(client, worldId) {
  return {
    search: async ({ query, topK, minScore }, { signal } = {}) =>
      dataOf(
        await searchWorld({
          client,
          path: { worldId },
          body: { query, limit: topK, minScore },
          signal,
        }),
      ),
    sparql: async ({ query }) => ({
      kind: "select",
      data: dataOf(await sparqlWorld({ client, path: { worldId }, body: { query } })),
    }),
  };
}
