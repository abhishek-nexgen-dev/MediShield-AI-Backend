function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build the Password Reset email payload.
 *
 * @param {{
 *   displayName?: string,
 *   resetToken: string,
 *   expiresMinutes?: number,
 * }} params
 */
export function buildPasswordResetEmail({ displayName, resetToken, expiresMinutes = 15 }) {
  const safeName = escapeHtml(displayName || 'User');
  const safeToken = escapeHtml(resetToken);

  const subject = '[MediShield AI] Password Reset Request';

  const html = `
<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:0;background:#f4f7fb;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
    <table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px;">
      <tr>
        <td align="center">
          <table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
            <tr>
              <td style="background:#1d4ed8;color:#ffffff;padding:20px 24px;">
                <h1 style="margin:0;font-size:20px;">MediShield AI — Password Reset</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;line-height:1.6;font-size:14px;">
                <p style="margin-top:0;">Hello ${safeName},</p>
                <p>
                  We received a request to reset your MediShield AI account password.
                  Use the one-time reset token below within <strong>${expiresMinutes} minutes</strong>:
                </p>
                <div style="background:#f3f4f6;border:1px solid #d1d5db;border-radius:6px;padding:12px 16px;margin:16px 0;font-family:monospace;font-size:13px;word-break:break-all;">
                  ${safeToken}
                </div>
                <p>
                  If you did not request a password reset, you can safely ignore this email.
                  Your current password will remain unchanged.
                </p>
                <p style="margin-bottom:0;color:#6b7280;font-size:12px;">
                  — MediShield AI Security Team
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
  `.trim();

  const text = [
    `Hello ${displayName || 'User'},`,
    '',
    `We received a request to reset your MediShield AI account password.`,
    `Use this one-time reset token within ${expiresMinutes} minutes:`,
    '',
    resetToken,
    '',
    'If you did not request this, you can safely ignore this email.',
  ].join('\n');

  return { subject, html, text };
}
