import express from "express";
import type { AppConfig } from "./config";
import type { Logger } from "./logger";
import { handleTraineeWebhook } from "./trainee/webhook";
import { JobQueue } from "./trainee/queue";

export function createApp(config: AppConfig, log: Logger) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  const queue = new JobQueue(config, log);

  app.get("/healthz", (_req, res) => {
    res.status(200).json({ status: "ok", uptime: process.uptime() });
  });

  app.post("/trainee", async (req, res) => {
    const signature = req.header("x-plane-signature");
    const result = await handleTraineeWebhook(
      { config, queue, log },
      { signature, body: req.body },
    );
    res.status(result.status).json(result.body);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "not found" });
  });

  return { app, queue };
}
