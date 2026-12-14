import { jest } from '@jest/globals';
import { indianMobile, sendWhatsAppTemplate } from '../Fast2Sms.provider.mjs';

const settings = {
  enabled: true,
  apiKey: 'fake-test-provider-key',
  phoneNumberId: '4321',
  templates: { NOTIFICATION: '5678', REMINDER: '5679' },
};
const message = { number: '+916000000123', kind: 'REMINDER', jobId: 'local-job-id' };

test.each([
  ['+916000000123', '6000000123'],
  ['916000000123', '6000000123'],
  ['6000000123', '6000000123'],
  ['+12025550123', null],
  ['6000000123,6000000124', null],
])('normalizes only a single Indian mobile destination (%s)', (number, expected) => {
  expect(indianMobile(number)).toBe(expected);
});

test('sends a server-selected approved template using the Fast2SMS JSON contract', async () => {
  const fetcher = jest.fn(async () => Response.json({ return: true, request_id: 'W_TEST' }));
  expect(await sendWhatsAppTemplate(message, settings, fetcher)).toEqual({
    providerRequestId: 'W_TEST',
  });
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe('https://www.fast2sms.com/dev/whatsapp');
  expect(request.method).toBe('POST');
  expect(request.headers.authorization).toBe(settings.apiKey);
  expect(request.redirect).toBe('error');
  expect(JSON.parse(request.body)).toEqual({
    message_id: '5679',
    numbers: '6000000123',
    phone_number_id: '4321',
    udf1: 'local-job-id',
  });
});

test('disabled delivery and unsupported destinations make no provider request', async () => {
  const fetcher = jest.fn();
  expect(await sendWhatsAppTemplate(message, { ...settings, enabled: false }, fetcher)).toEqual({
    error: 'WHATSAPP_NOT_CONFIGURED',
  });
  expect(
    await sendWhatsAppTemplate({ ...message, number: '+12025550123' }, settings, fetcher)
  ).toEqual({ error: 'UNSUPPORTED_DESTINATION' });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([
  [
    'confirmed rejection',
    () => Response.json({ return: false, errors: { numbers: ['raw private value'] } }),
    'PROVIDER_REJECTED',
  ],
  ['malformed confirmation', () => Response.json({ return: true }), 'DISPATCH_UNCONFIRMED'],
  ['provider server error', () => new Response('', { status: 503 }), 'DISPATCH_UNCONFIRMED'],
  [
    'network error',
    () => {
      throw new Error('unsafe request body');
    },
    'DISPATCH_UNCONFIRMED',
  ],
])('returns a redacted result for %s', async (_name, fetcher, expected) => {
  expect(await sendWhatsAppTemplate(message, settings, fetcher)).toEqual({ error: expected });
});
