import { mailTransporter } from '../../../config/mail.config.mjs';
import DOTENV from '../../../constant/dotenv.constant.mjs';

/**
 * Send an email via the configured Nodemailer transporter.
 * Never throws on disabled mail or transport failure so clinical/onboarding
 * database transactions are never rolled back by transient SMTP issues.
 *
 * @param {{ to: string, subject: string, html: string, text?: string }} options
 * @returns {Promise<{ sent: boolean, messageId?: string, reason?: string }>}
 */
export async function sendMail({ to, subject, html, text }) {
  if (!mailTransporter) {
    return { sent: false, reason: 'MAIL_DISABLED_OR_UNCONFIGURED' };
  }

  try {
    const info = await mailTransporter.sendMail({
      from: DOTENV.MAIL_FROM,
      to,
      subject,
      html,
      ...(text ? { text } : {}),
    });

    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error('[mail] Failed to send email:', err instanceof Error ? err.message : err);
    return {
      sent: false,
      reason: err instanceof Error ? err.message : 'SMTP_ERROR',
    };
  }
}

export default sendMail;
