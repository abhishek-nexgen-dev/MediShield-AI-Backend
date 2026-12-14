import config from '../../../config/config.mjs';

export function indianMobile(value) {
  const match = /^(?:\+?91)?([6-9]\d{9})$/.exec(value ?? '');
  return match?.[1] ?? null;
}

export async function sendWhatsAppTemplate(
  { number, kind, jobId },
  settings = config.whatsapp,
  fetcher = globalThis.fetch
) {
  const mobile = indianMobile(number);
  const template = settings.templates[kind];
  if (!settings.enabled || !settings.apiKey || !template)
    return { error: 'WHATSAPP_NOT_CONFIGURED' };
  if (!mobile) return { error: 'UNSUPPORTED_DESTINATION' };

  try {
    const response = await fetcher('https://www.fast2sms.com/dev/whatsapp', {
      method: 'POST',
      headers: {
        authorization: settings.apiKey,
        'Content-Type': 'application/json',
        accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        message_id: template,
        numbers: mobile,
        ...(settings.phoneNumberId && { phone_number_id: settings.phoneNumberId }),
        udf1: jobId,
      }),
    });
    if (response.status >= 500) return { error: 'DISPATCH_UNCONFIRMED' };
    if (!response.ok) return { error: 'PROVIDER_REJECTED' };
    const data = await response.json();
    if (data?.return === false) return { error: 'PROVIDER_REJECTED' };
    if (
      data?.return === true &&
      typeof data.request_id === 'string' &&
      /^W[A-Za-z0-9_-]{1,127}$/.test(data.request_id)
    ) {
      return { providerRequestId: data.request_id };
    }
    return { error: 'DISPATCH_UNCONFIRMED' };
  } catch {
    return { error: 'DISPATCH_UNCONFIRMED' };
  }
}
