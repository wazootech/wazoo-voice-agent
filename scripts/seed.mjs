// Seed the demo world with a small project graph and build its search index.
// Idempotent: fixed IRIs, so re-running writes the same triples.
// Usage: platform secrets run -- node scripts/seed.mjs   (or export the env vars yourself)
// Requires WORLDS_TOKEN and WORLD_ID.
import { importWorld, reindexWorld } from "@wazootech/worlds-client";
import { createWorldClient, dataOf } from "../world.mjs";

const client = createWorldClient();
const worldId = process.env.WORLD_ID;

const turtle = `@prefix demo: <https://demo.wazoo.dev/> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix schema: <https://schema.org/> .
@prefix wazoo: <https://schema.wazoo.dev/> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

demo:ethan a schema:Person ;
  rdfs:label "Ethan Davidson" ;
  schema:jobTitle "Founder" .

demo:wazoo a schema:Project ;
  rdfs:label "Wazoo" ;
  rdfs:description "World models as a service for AI agents" ;
  wazoo:owner demo:ethan .

demo:worlds a schema:Project ;
  rdfs:label "Worlds" ;
  rdfs:description "The RDF data plane: worlds store facts, hybrid search, and SPARQL" ;
  wazoo:owner demo:ethan .

demo:docs a schema:Project ;
  rdfs:label "docs.wazoo.dev" ;
  rdfs:description "The documentation site for Wazoo" ;
  wazoo:owner demo:ethan .

demo:sparql-engine a schema:Project ;
  rdfs:label "SPARQL Engine" ;
  rdfs:description "A zero-dependency SPARQL 1.1 and 1.2 engine" ;
  wazoo:owner demo:ethan .

demo:memorybench a schema:Project ;
  rdfs:label "Wazoo Memorybench" ;
  rdfs:description "A benchmark for agent memory systems" ;
  wazoo:owner demo:ethan .
`;

const { imported } = dataOf(
  await importWorld({
    client,
    path: { worldId },
    body: { data: turtle, contentType: "text/turtle" },
  }),
);
console.log(`imported quads: ${imported.quads}`);

// Keyword search reads the chunk index; it stays empty until reindex runs.
dataOf(await reindexWorld({ client, path: { worldId } }));
console.log("reindexed");
