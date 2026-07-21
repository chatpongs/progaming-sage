import type { Logger } from "../logger";

/** Post a plain-text alert to the configured webhook (e.g. a chat/incoming-webhook endpoint). */
export async function sendAlert(
  alertWebhookUrl: string,
  message: string,
  log: Logger,
): Promise<void> {
  log.error({ alert: message }, "ALERT");
  if (!alertWebhookUrl) return;
  try {
    await fetch(alertWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `🚨 [sage] ${message}` }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    log.error({ err }, "failed to deliver alert webhook");
  }
}
