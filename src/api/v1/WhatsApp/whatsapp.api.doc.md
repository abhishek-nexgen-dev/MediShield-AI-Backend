# Fast2SMS WhatsApp notifications and reminders

Receptionists can record a patient’s WhatsApp opt-in, queue a notification for immediate dispatch, or schedule a reminder from the patient details page. The recipient is the Indian mobile number on the selected hospital’s patient record. The message uses a server-selected utility template.

## Configure Fast2SMS

Connect the sender in Fast2SMS WhatsApp Manager and obtain two approved utility templates with no variable slots or media headers. Use Fast2SMS’s **Message ID** for each template. Example template text is “You have an update from your care team. Please contact the hospital for details.” For reminders, use “This is a reminder from your care team. Please contact the hospital if you have questions.” Use the API key from the Fast2SMS account’s utility settings. [Fast2SMS template API](https://www.fast2sms.com/help/whatsapp-api-send-template/) · [Fast2SMS API key setup](https://www.fast2sms.com/help/whatsapp-api-key-access-token/)

Set the following in the backend’s local environment or secret manager.

| Variable | Value |
| --- | --- |
| `FAST2SMS_WHATSAPP_ENABLED` | Set to `true` after configuring the sender, templates, and secrets. The default is `false`. |
| `FAST2SMS_API_KEY` | Fast2SMS API key available only to the backend. |
| `FAST2SMS_WHATSAPP_PHONE_NUMBER_ID` | Optional connected sender ID. Set it to choose a specific sender. |
| `FAST2SMS_WHATSAPP_NOTIFICATION_TEMPLATE_ID` | Approved Fast2SMS Message ID for immediate notifications. |
| `FAST2SMS_WHATSAPP_REMINDER_TEMPLATE_ID` | Approved Fast2SMS Message ID for reminders. |
| `WHATSAPP_CONTACT_HMAC_KEY` | Stable private key for binding consent to the patient’s current number. Generate it with `openssl rand -hex 32`. Rotating it requires a fresh opt-in. |

From the backend root, start the API and run `pnpm worker:whatsapp` in a separate process. For troubleshooting, `pnpm worker:whatsapp --once` processes a bounded batch of due jobs. The reception page converts the browser’s local reminder time to an ISO timestamp, and the worker reads due records from PostgreSQL. Health alerts, appointment integrations, and webhook processing are outside this workflow.

## Reception API

The patient-scoped base route is `/api/v1/patients/{patientId}/whatsapp`. It requires an active receptionist session for that hospital. Web calls send `X-Hospital-Context` and use staff cookies.

| Operation | Request and result |
| --- | --- |
| `GET /` | Shows whether delivery is enabled, whether the patient’s number is supported, current opt-in, and recent message states. |
| `PUT /consent` | Accepts JSON with `granted: true` after the patient opts in, or `granted: false` after withdrawal. Withdrawal cancels queued jobs. |
| `POST /messages` | Requires a UUID v4 in `Idempotency-Key`. Send `kind: "NOTIFICATION"` for a due-now notification or `kind: "REMINDER"` with a future timezone-qualified ISO `scheduledAt`. An accepted queue write returns `202`. Reusing the same key and request returns the same job. |
| `DELETE /messages/{messageId}` | Cancels a queued message. A job already in dispatch cannot be recalled from this endpoint. |

The durable queue stores scoped record references, schedule, and delivery state. The worker checks the active staff assignment, hospital, patient, and still-valid consent against the current phone number before sending. If the provider accepts the template it records the Fast2SMS request ID. If the outcome is uncertain, check that ID or the Fast2SMS logs before attempting a new dispatch. Provider acceptance is shown as **Accepted by Fast2SMS**. Delivery and read reports remain in Fast2SMS. [Fast2SMS response contract](https://www.fast2sms.com/help/whatsapp-api-send-template/)

When testing, use fictional recipients, isolated PostgreSQL, and a mocked provider. The backend suite verifies the exact provider request and redacted failure handling. A separate browser test covers opt-in, scheduled reminders, cancellation, revocation, hospital isolation, and concurrent job claims.
