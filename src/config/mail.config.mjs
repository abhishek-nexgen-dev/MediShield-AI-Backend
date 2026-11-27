import nodemailer from 'nodemailer';
import DOTENV from '../constant/dotenv.constant.mjs';

/**
 * Nodemailer transporter configured for Gmail SMTP (or custom SMTP host).
 * Returns `null` when `MAIL_ENABLED=false` or SMTP credentials are missing.
 */
export const mailTransporter =
  DOTENV.MAIL_ENABLED && DOTENV.SMTP_USER && DOTENV.SMTP_PASS
    ? nodemailer.createTransport({
        host: DOTENV.SMTP_HOST,
        port: DOTENV.SMTP_PORT,
        secure: DOTENV.SMTP_SECURE,
        auth: {
          user: DOTENV.SMTP_USER,
          pass: DOTENV.SMTP_PASS,
        },
      })
    : null;

export default mailTransporter;
