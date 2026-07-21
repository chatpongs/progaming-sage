import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: "progaming-sage" },
  redact: {
    // Never log credentials or webhook secrets, even accidentally.
    paths: [
      "req.headers.authorization",
      "req.headers[\"x-plane-signature\"]",
      "req.headers[\"x-api-key\"]",
      "*.apiKey",
      "*.webhookSecret",
    ],
    censor: "[redacted]",
  },
});

export type Logger = typeof logger;
