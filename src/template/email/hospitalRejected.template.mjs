function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build the Hospital Onboarding Rejected email payload.
 *
 * @param {{
 *   contactName?: string,
 *   hospitalName: string,
 *   reason: string,
 * }} params
 */
export function buildHospitalRejectedEmail({ contactName, hospitalName, reason }) {
  const safeName = escapeHtml(contactName || 'Hospital Applicant');
  const safeHospital = escapeHtml(hospitalName);
  const safeReason = escapeHtml(reason);

  const subject = `[MediShield AI] Update on your hospital application for "${hospitalName}"`;

  const html = `
<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:0;background:#f4f7fb;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
    <table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px;">
      <tr>
        <td align="center">
          <table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
            <tr>
              <td style="background:#b91c1c;color:#ffffff;padding:20px 24px;">
                <h1 style="margin:0;font-size:20px;">MediShield AI — Application Rejected</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;line-height:1.6;font-size:14px;">
                <p style="margin-top:0;">Hello ${safeName},</p>
                <p>
                  Thank you for applying to onboard <strong>${safeHospital}</strong> on MediShield AI.
                  After review, your application was <strong>rejected</strong>.
                </p>
                <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:12px 16px;margin:16px 0;font-size:13px;">
                  <strong>Reason:</strong><br />
                  ${safeReason}
                </div>
                <p>
                  If you believe this was an error or have updated registration documentation, you
                  may submit a new onboarding application with the corrected details.
                </p>
                <p style="margin-bottom:0;color:#6b7280;font-size:12px;">
                  — MediShield AI Platform Team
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
    `Hello ${contactName || 'Hospital Applicant'},`,
    '',
    `Your onboarding application for ${hospitalName} has been REJECTED.`,
    `Reason: ${reason}`,
    '',
    'You may submit a new onboarding application once the issues above are addressed.',
  ].join('\n');

  return { subject, html, text };
}
