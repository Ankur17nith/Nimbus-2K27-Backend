/**
 * Sends one-time codes by email.
 *   SMTP_URL   e.g. smtps://user:pass@smtp.example.com:465   (required outside development/test)
 *   MAIL_FROM  sender address
 * Without SMTP_URL in development or test, the code is printed to the server log.
 */
import { isDevOrTest } from "../config/runtimeEnv.js";

let transport;

export function assertMailConfig(env = process.env) {
  if (!isDevOrTest(env) && (!env.SMTP_URL || !env.MAIL_FROM)) {
    throw new Error("SMTP_URL and MAIL_FROM must be set unless NODE_ENV is development or test");
  }
}

export async function sendCodeEmail({ to, code, purpose }) {
  const subject = purpose === "reset" ? "Reset your Nimbus password" : "Verify your Nimbus email";
  const text = `Your Nimbus code is ${code}. It expires in 10 minutes. If you did not ask for it, ignore this email.`;

  if (!process.env.SMTP_URL) {
    assertMailConfig();
    if (process.env.NODE_ENV !== "test") console.log(`[MAIL:dev] ${to} ${purpose} code: ${code}`);
    return;
  }
  if (!transport) {
    const { default: nodemailer } = await import("nodemailer");
    transport = nodemailer.createTransport(process.env.SMTP_URL);
  }
  await transport.sendMail({ from: process.env.MAIL_FROM, to, subject, text });
}
