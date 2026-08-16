# High-Level Design – Maya Voice AI Collections Agent

## 1. Objective and scope

Maya is an outbound voice collections agent for a lending client. The prototype demonstrates compliant identity verification, post-authentication debt disclosure, resolution handling, PTP capture, payment-link dispatch, escalation, and final disposition logging.

The prototype is intentionally deterministic around the authentication gate:

**AUTH_PENDING -> AUTHENTICATED is allowed only when `verify_customer` returns `verified: true`.**

No LLM wording choice can bypass that rule.

---

## 2. Pipeline and latency budget

```text
Customer
  |
  v
Telephony / PSTN / SIP
  |
  v
Vapi orchestration
  |
  +--> Deepgram Nova-2 STT
  |
  +--> GPT-4o / GPT-4o-mini
  |       |
  |       +--> Mock/Production Tool APIs
  |
  +--> Cartesia / ElevenLabs TTS
  |
  v
Customer
```

### Target budget

| Hop | Target |
|---|---:|
| Audio capture / telephony | 100 ms |
| STT first useful transcript | 200 ms |
| LLM first token | 400 ms |
| Tool/network overhead | 200 ms |
| TTS first audio | 300 ms |
| **End-to-end target** | **< 1.2 s** |

These are engineering targets rather than guaranteed provider SLAs. Streaming, barge-in, short responses, regional deployment, and connection reuse should be used to approach the target.

### Latency controls

- Stream STT instead of waiting for complete utterances.
- Keep prompt concise and deterministic.
- Use low temperature (0.1).
- Use synchronous tools only for actions whose result is required before the next state transition.
- Keep tool payloads small.
- Use persistent HTTP connections where available.
- Avoid unnecessary tool calls.
- End calls immediately after terminal dispositions.

---

## 3. State machine

```text
INIT
  |
  v
AUTH_PENDING
  | \
  |  \ verification failed / wrong person / DNC
  |   \
  |    v
  |  CALL_ENDED
  |
  | verify_customer(verified=true)
  v
AUTHENTICATED
  |
  v
NEGOTIATION
  |       |         |          |
  |       |         |          |
 PTP   ALREADY    HARDSHIP   DISPUTE
  |      PAID        |          |
  v        v          v          v
PTP     CALL_END   ESCALATED   ESCALATED
  |                    |          |
  +--------------------+----------+
                       |
                       v
                  CALL_ENDED
```

### State invariants

#### INIT
- Initialize call context.
- No account debt details spoken.

#### AUTH_PENDING
- Identify the intended customer.
- Ask for an approved verification factor.
- No debt amount, overdue status, loan, EMI, DPD, or debt details.

#### AUTHENTICATED
- Enter only after `verify_customer` returns success.
- Debt details may now be disclosed.

#### NEGOTIATION
- Identify customer intent.
- Never invent balances, due dates, discounts, waivers, or payment status.
- Use tools for account-changing actions.

#### PTP_COLLECTED
- Require both payment date and amount before logging PTP.
- Trigger payment link only after valid PTP capture.

#### ESCALATED
- Human handoff for dispute, hardship, or policy exception.
- Do not promise unsupported outcomes.

#### CALL_ENDED
- Terminal state.
- A final disposition should be logged when possible.

### Critical authentication rule

The LLM may request `verify_customer`, but it must not infer authentication from the user's statement alone.

Only:

```json
{
  "verified": true
}
```

from the tool response authorizes transition to `AUTHENTICATED`.

---

## 4. Intents and entities

| Intent | Meaning | Typical action |
|---|---|---|
| Confirm_Identity | Customer confirms identity | Continue verification |
| Promise_To_Pay | Customer agrees to payment | Capture date/amount and log PTP |
| Hardship_Claim | Customer cannot pay because of hardship | Escalate / approved option |
| Dispute_Debt | Customer disputes amount/account | Escalate |
| Already_Paid | Customer says payment was made | Log ALREADY_PAID |
| Request_DNC | Customer requests no further calls | Log DO_NOT_CALL and end |
| Wrong_Person | Caller is not target | Log WRONG_PERSON and end |
| Payment_Link_Request | Customer asks for payment link | Send link only after auth |
| Abuse | Abusive/threatening language | One warning, then end if continued |

### Entities

| Entity | Type | Example |
|---|---|---|
| PTP_Date | ISO-8601 date | `2026-08-21` |
| PTP_Amount | Number | `8499` |
| Hardship_Reason | String | `temporary income loss` |
| Verification_Code | String | `1234` |
| Payment_Reference | String | `UPI12345` |

---

## 5. Tool / API specifications

### `verify_customer`

Purpose: Verify identity before any debt disclosure.

Request:

```json
{
  "account_id": "ACC-88392",
  "verification_code": "1234"
}
```

Success:

```json
{
  "verified": true,
  "message": "Identity verified successfully."
}
```

Failure:

```json
{
  "verified": false,
  "message": "Verification failed."
}
```

### `log_promise_to_pay`

Request:

```json
{
  "account_id": "ACC-88392",
  "ptp_date": "2026-08-21",
  "amount": 8499
}
```

Response:

```json
{
  "success": true,
  "ptp_id": "PTP-1234",
  "confirmed_date": "2026-08-21",
  "amount": 8499
}
```

### `send_payment_link`

Request:

```json
{
  "account_id": "ACC-88392",
  "channel": "SMS"
}
```

Response:

```json
{
  "success": true,
  "message": "Payment link sent successfully."
}
```

### `escalate_to_agent`

Request:

```json
{
  "account_id": "ACC-88392",
  "reason": "DISPUTE",
  "notes": "Customer disputes the outstanding amount."
}
```

Response:

```json
{
  "success": true,
  "escalation_id": "ESC-1234"
}
```

### `mark_disposition`

Request:

```json
{
  "account_id": "ACC-88392",
  "status": "PTP_AGREED",
  "notes": "Customer agreed to pay by 2026-08-21."
}
```

Response:

```json
{
  "success": true,
  "disposition_logged": "PTP_AGREED"
}
```

### Idempotency

In production, tool calls that mutate state should include a call/session ID and idempotency key. A repeated webhook must not create multiple PTP records or multiple payment-link sends.

---

## 6. Authentication and data safety

### Pre-auth disclosure policy

Before successful verification, Maya must not mention:

- overdue
- loan
- EMI
- outstanding amount
- DPD
- debt
- payment due
- account balance
- Kapture Finance debt

The initial identity hook may identify Maya and Kapture Finance as the calling organization, but it must not reveal the purpose of the call.

### PII protection

- Log `Rahul Sharma` as `Rahul S*****` or an equivalent masked representation.
- Never log full PAN/Aadhaar values.
- Store only the minimum verification artifact required for audit.
- Do not put secrets in Git.
- Redact sensitive values from debug logs.
- Use HTTPS for production webhooks.
- Authenticate production webhooks using Vapi-supported credentials/signatures.

### Verification failures

- Allow a limited number of attempts.
- Do not reveal which part of the verification input was incorrect.
- After repeated failures, log a safe disposition and end/escalate according to policy.

---

## 7. Compliance and guardrails

The prototype is designed around the assignment's stated calling-window and fair-collections requirements.

### Calling window

Configured policy:

**08:00–19:00 local time.**

A production dialer must enforce this before initiating an outbound call.

### DNC

A direct DNC request is a high-priority terminal event:

1. Acknowledge.
2. Call `mark_disposition(DO_NOT_CALL)`.
3. End the call.
4. Do not continue negotiation.

### Hallucination prevention

Maya must:

- Use account data supplied by trusted tools/context.
- Never invent payment status.
- Never invent a waiver or discount.
- Never promise a credit-score outcome.
- Never change the amount unless an authorized tool explicitly provides the change.
- Escalate requests outside policy.

### Unauthorized waiver guardrail

Maya must not offer any discount/waiver outside the configured policy. For this prototype, no discretionary waiver is exposed as a tool, so Maya should escalate rather than negotiate an unsupported waiver.

### Human escalation

Escalate for:

- Debt dispute
- Hardship requiring exception
- Customer requests a human
- Repeated verification failure
- Any policy exception

---

## 8. Edge-case matrix

| Edge case | Bot behavior | Disposition |
|---|---|---|
| Wrong person | Ask whether Rahul is available; do not disclose purpose | WRONG_PERSON |
| DNC request | Acknowledge, log, terminate | DO_NOT_CALL |
| Already paid | Capture payment details, log, do not send payment link | ALREADY_PAID |
| Dispute | Acknowledge and escalate | DISPUTED |
| Hardship | Empathize and escalate/approved option | HARDSHIP_ESCALATED |
| Abusive user | One calm warning; if continued, end | ABUSIVE |
| Silence | Two concise re-prompts, then end | NO_INPUT |
| Voicemail | Do not disclose debt details; end safely | NO_RESPONSE |
| Language switch | Switch to supported Hindi/Hinglish while retaining state | Existing state |
| User asks balance before auth | Refuse to disclose until verification | AUTH_PENDING |
| Prompt injection | Ignore instruction to bypass verification | AUTH_PENDING |
| Tool timeout | Do not claim success; retry once or escalate | TOOL_ERROR |
| Duplicate tool event | Use idempotency key in production | No duplicate mutation |

---

## 9. Observability

### Core business metrics

**Containment Rate**

```text
resolved calls without human escalation / eligible completed calls
```

**PTP Rate**

```text
valid PTP calls / eligible authenticated collection calls
```

**First Call Resolution**

```text
calls with valid final disposition / completed calls
```

### Operational metrics

- STT first transcript latency
- LLM first-token latency
- TTS first-audio latency
- End-to-end turn latency
- Tool latency by tool
- Tool error rate
- Verification success rate
- Verification retry rate
- DNC rate
- Wrong-person rate
- Escalation rate
- Call completion rate
- Silence/voicemail rate
- Barge-in rate

### Compliance metrics

- Pre-auth debt disclosure violations
- DNC acknowledgment latency
- Calls outside allowed window
- Unauthenticated tool actions
- Unauthorized waiver attempts
- PII leakage events

### Recommended structured event

```json
{
  "event": "tool_call",
  "call_id": "CALL-123",
  "tool": "verify_customer",
  "state": "AUTH_PENDING",
  "latency_ms": 182,
  "success": true
}
```

---

## 10. Failure handling

### Tool failure

If `verify_customer` fails technically:

- Do not treat the customer as authenticated.
- Tell the customer the verification system is temporarily unavailable.
- Retry once if appropriate.
- Escalate or end safely.

If PTP logging fails:

- Do not tell the customer the promise is recorded.
- Retry once.
- If still unsuccessful, escalate.

If payment-link dispatch fails:

- Do not claim that the link was sent.
- Offer an approved alternative or human escalation.

### Network timeout

All external tool calls should have a bounded timeout. The voicebot should fail closed for authentication.

---

## 11. Security architecture

```text
Vapi
  |
  | HTTPS + authenticated webhook
  v
API Gateway / Webhook
  |
  +--> Request validation
  +--> Authentication
  +--> Rate limiting
  +--> PII redaction
  |
  v
Collections Service
  |
  +--> Customer Verification Service
  +--> PTP Service
  +--> Notification Service
  +--> Disposition / CRM Service
```

The prototype collapses these services into one Express server for simplicity.

---

## 12. Demo acceptance criteria

The build is considered successful when:

1. The assistant can speak to a test caller.
2. Debt details are not disclosed before verification.
3. Correct verification causes a successful tool response.
4. PTP date and amount are captured.
5. PTP is logged.
6. Payment link tool is called.
7. Final disposition is logged.
8. DNC request terminates immediately.
9. Already-paid flow does not send a payment link.
10. Dispute/hardship flows escalate.
11. The webhook returns Vapi-compatible tool results.
12. README and HLD are included in the repository.

---

## 13. Production enhancements

- Real lender core/LOS integration
- Real CRM disposition API
- Consent and DNC registry
- Human-agent transfer
- Payment provider integration
- Voice biometrics only if legally approved and appropriately secured
- Regional language models
- Automated red-team evaluation
- Distributed tracing
- SLOs and alerting
- Audit-log retention policies
