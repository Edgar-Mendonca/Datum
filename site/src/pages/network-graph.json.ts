// The Datum network's graph as one JSON file, loaded by the network page after it appears (src/scripts/network.ts).
import { loadBrain, TYPE_COLOR, ANCHOR } from "../lib/brain";

export async function GET() {
  const brain = await loadBrain();
  const body = JSON.stringify({ types: brain.types, colors: TYPE_COLOR, anchors: ANCHOR, apps: brain.apps, nodes: brain.nodes, edges: brain.edges });
  return new Response(body, { headers: { "Content-Type": "application/json" } });
}
