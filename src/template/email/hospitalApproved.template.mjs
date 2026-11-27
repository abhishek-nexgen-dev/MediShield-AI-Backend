/**
 * Escape HTML special characters to prevent injection in email templates.
 * @param {string} value
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build the Hospital Onboarding Approved email payload.
 *
 * @param {{
 *   contactName?: string,
 *   hospitalName: string,
 *   hospitalCode: string,
 *   contactEmail: string,
 *   assignedRole: string,
 *   reason?: string,
 * }} params
 */
export function buildHospitalApprovedEmail({
  contactName,
  hospitalName,
  hospitalCode,
  contactEmail,
  assignedRole,
  reason,
}) {
  const safeName = escapeHtml(contactName || 'Hospital Administrator');
  const safeHospital = escapeHtml(hospitalName);
  const safeCode = escapeHtml(hospitalCode);
  const safeEmail = escapeHtml(contactEmail);
  const safeRole = escapeHtml(assignedRole);
  const safeReason = reason ? escapeHtml(reason) : '';

  const subject = `[MediShield AI] Your hospital "${hospitalName}" has been approved`;

  const html = `
<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:0;background:#f4f7fb;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
    <table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px;">
      <tr>
        <td align="center">
          <table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
            <tr>
              <td style="background:#0f766e;color:#ffffff;padding:20px 24px;">
                <h1 style="margin:0;font-size:20px;">MediShield AI — Hospital Approved</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;line-height:1.6;font-size:14px;">
                <p style="margin-top:0;">Hello ${safeName},</p>
                <p>
                  Congratulations! Your onboarding application for <strong>${safeHospital}</strong>
                  has been <strong>approved</strong> by the MediShield AI Platform Administrator.
                </p>
                <table width="100%" cellpadding="8" cellspacing="0" style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;margin:16px 0;font-size:13px;">
                  <tr>
                    <td><strong>Hospital Name</strong></td>
                    <td>${safeHospital}</td>
                  </tr>
                  <tr>
                    <td><strong>Hospital Code</strong></td>
                    <td><code>${safeCode}</code></td>
                  </tr>
                  <tr>
                    <td><strong>Account Email</strong></td>
                    <td>${safeEmail}</td>
                  </tr>
                  <tr>
                    <td><strong>Assigned Role</strong></td>
                    <td><code>${safeRole}</code></td>
                  </tr>
                  ${
                    safeReason
                      ? `<tr><td><strong>Reviewer Note</strong></td><td>${safeReason}</td></tr>`
                      : ''
                  }
                </table>
                <p>
                  Your account is now <strong>ACTIVE</strong>. You can sign in using your registered
                  email and password to configure departments, wards, beds, and staff.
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
    `Hello ${contactName || 'Hospital Administrator'},`,
    '',
    `Your onboarding application for ${hospitalName} has been APPROVED.`,
    `Hospital Code: ${hospitalCode}`,
    `Account Email: ${contactEmail}`,
    `Assigned Role: ${assignedRole}`,
    ...(reason ? [`Reviewer Note: ${reason}`] : []),
    '',
    'Your account is now ACTIVE. You can sign in with your registered email and password.',
  ].join('\n');

  return { subject, html, text };
}
