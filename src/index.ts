import { loadConfig } from "./config";
import { logger } from "./logger";
import { createApp } from "./app";

async function main(): Promise<void> {
  const config = loadConfig();
  const { app } = createApp(config, logger);

  const server = app.listen(config.port, () => {
    logger.info(
      {
        port: config.port,
        skillsDir: config.copilot.skillsDir,
        model: config.copilot.model,
        candidatesProjectId: config.plane.candidatesProjectId || "(identifier-only filter)",
      },
      "progaming-sage listening",
    );
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.fatal({ err }, "fatal startup error");
  process.exit(1);
});
