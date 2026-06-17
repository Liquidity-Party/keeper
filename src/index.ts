import "./ws-compat.js"; // must precede any viem import; see ws-compat.ts
import { createClients } from "./clients.js";
import { loadConfig } from "./config.js";
import { Keeper } from "./keeper.js";
import { log } from "./log.js";

async function main() {
  const config = loadConfig();
  const clients = createClients(config);
  const keeper = new Keeper(config, clients);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutdown signal received", { signal });
    void keeper.stop().finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => {
    log.error("unhandledRejection", { reason: String(reason) });
  });

  await keeper.start();
}

main().catch((err) => {
  log.error("fatal", { err: err instanceof Error ? err.stack ?? err.message : String(err) });
  process.exit(1);
});
