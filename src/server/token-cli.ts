import { generateAgentToken, sha256Hex } from "./auth";

const args = Bun.argv.slice(2);
const command = args[0] ?? "generate";

if (command === "generate") {
  const agentIndex = args.indexOf("--agent");
  const agent = agentIndex >= 0 ? args[agentIndex + 1] : undefined;
  const generated = generateAgentToken();
  console.log(
    JSON.stringify(
      {
        agent: agent ?? null,
        token: generated.token,
        hash: generated.hash,
        env_value: generated.hash,
      },
      null,
      2,
    ),
  );
} else if (command === "hash") {
  const token = args[1];
  if (!token) {
    console.error("usage: bun run src/server/token-cli.ts hash <token>");
    process.exit(1);
  }
  console.log(sha256Hex(token));
} else {
  console.error("usage: bun run src/server/token-cli.ts [generate [--agent name]|hash <token>]");
  process.exit(1);
}
