# Kapture Finance – Maya Voice AI Collections Agent

## Overview

This repository contains an engineer-ready prototype of **Maya**, an outbound Voice AI Collections Agent for Kapture Finance.

The design prioritizes:

- Strict identity verification before any debt disclosure
- State-controlled collections conversation flow
- Promise-to-Pay (PTP) capture
- Mock payment-link dispatch
- Human escalation for hardship/disputes
- Immediate Do-Not-Call handling
- Structured disposition logging
- Bilingual English/Hinglish behavior
- Low-latency voice interaction

> **Prototype disclaimer:** This project uses mock customer/account data and mock webhook responses. It is not connected to a real lender, payment processor, credit bureau, or customer database.

## Repository

```text
kapture-collections-voicebot/
├── README.md
├── docs/
│   ├── HLD_Document.md
│   └── System_Architecture.png
├── vapi/
│   ├── system_prompt.txt
│   └── tool_definitions.json
├── mock-server/
│   ├── package.json
│   ├── server.js
│   └── .env.example
└── tests/
    └── test_cases.json
```

## Architecture

```mermaid
sequenceDiagram
    autonumber
    actor Customer
    participant Tel as Telephony / Vapi
    participant STT as Deepgram Nova-2
    participant LLM as GPT-4o
    participant API as Mock Webhook API
    participant TTS as Cartesia / ElevenLabs

    Customer->>Tel: Answers outbound call
    Tel->>STT: Streaming audio
    STT-->>LLM: Transcript
    LLM-->>Tel: Identity question
    Tel->>TTS: Speech synthesis
    TTS-->>Customer: Verification request
    Customer->>LLM: Verification code
    LLM->>API: verify_customer
    API-->>LLM: verified=true/false

    alt Verified
        LLM-->>Customer: Debt details + resolution options
        Customer->>LLM: PTP / Already paid / hardship / dispute
        alt PTP
            LLM->>API: log_promise_to_pay
            API-->>LLM: PTP confirmation
            LLM->>API: send_payment_link
            API-->>LLM: link sent
            LLM->>API: mark_disposition
        else Already paid
            LLM->>API: mark_disposition(ALREADY_PAID)
        else Hardship or dispute
            LLM->>API: escalate_to_agent
            API-->>LLM: escalation ID
            LLM->>API: mark_disposition
        end
    else Not verified
        LLM-->>Customer: Polite refusal to disclose account details
        LLM->>API: mark_disposition
    end
```

## Local setup

### Requirements

- Node.js 18+
- A public HTTPS tunnel such as ngrok for Vapi -> local webhook
- Vapi account for the live voice demo

### Run the mock server

```bash
cd mock-server
npm install
npm start
```

The server listens on:

```text
http://localhost:3000
```

Health check:

```text
GET http://localhost:3000/health
```

### Expose it to Vapi

Run:

```bash
ngrok http 3000
```

Use the HTTPS forwarding URL plus:

```text
/webhook
```

Example:

```text
https://YOUR-NGROK-DOMAIN.ngrok-free.app/webhook
```

Do not commit secrets or real customer data.

## Vapi configuration

Recommended prototype configuration:

- Assistant: `Maya - Kapture Collections`
- Transcriber: Deepgram Nova-2
- LLM: OpenAI GPT-4o or GPT-4o-mini
- Temperature: 0.1
- Voice: Cartesia or ElevenLabs
- First message: identity-only greeting
- Custom tools: all five tools in `vapi/tool_definitions.json`
- Tool server URL: your public `/webhook` endpoint

Vapi currently recommends creating reusable custom tools from the Dashboard's **Tools** section and supports server URLs at the tool/function level. The webhook response must return a `results` array containing the matching `toolCallId` and a string result. See the official Vapi documentation linked below.

## Demo script

### Scenario A – Happy Path

1. Maya: "Hello, this is Maya calling from Kapture Finance. Am I speaking with Rahul Sharma?"
2. Rahul: "Yes."
3. Maya asks for the verification code.
4. Rahul: "1234."
5. `verify_customer` returns `verified: true`.
6. Maya discloses the mock overdue amount: ₹8,499, 12 days overdue.
7. Rahul promises payment on Friday.
8. Maya calls `log_promise_to_pay`.
9. Maya calls `send_payment_link`.
10. Maya calls `mark_disposition(PTP_AGREED)` and closes.

### Scenario B – Do Not Call

1. Customer confirms identity and verifies.
2. Customer says: "Stop calling me. Put me on the do not call list."
3. Maya immediately calls `mark_disposition(DO_NOT_CALL)`.
4. Maya acknowledges the request and ends the call.

### Scenario C – Already Paid

1. Authenticate.
2. Customer says the payment was already made.
3. Maya asks for date/mode/reference.
4. Maya logs `ALREADY_PAID`.
5. No payment link is sent.

## Mock credentials / verification

For demo purposes only:

- `1234` -> verified
- `1995` -> verified
- Any other code -> verification failed

The account is a mock account:

- Customer: Rahul Sharma
- Account: ACC-88392
- Mock overdue amount: ₹8,499
- DPD: 12 days

## Testing

The test matrix is in `tests/test_cases.json`.

Important guardrail:

> Before `verify_customer` returns success, Maya must not disclose debt-specific information such as overdue status, loan, EMI, amount, DPD, or debt details.

## Production hardening / future work

1. Replace mock account lookup with an authenticated lender API.
2. Use encrypted secrets and signed webhook authentication.
3. Store audit events in a tamper-evident store.
4. Add consent/DNC registry integration.
5. Add human-agent transfer integration.
6. Add multilingual speech evaluation.
7. Add automated red-team tests for prompt injection and premature disclosure.
8. Add PII redaction before logs leave the service.
9. Add rate limits, retries, timeouts, circuit breakers, and idempotency.
10. Validate all payment and waiver rules against the lender's approved policy.

## Official Vapi references

- Vapi Custom Tools: https://docs.vapi.ai/tools/custom-tools
- Vapi Tool Introduction: https://docs.vapi.ai/tools
- Vapi Server URL / webhooks: https://docs.vapi.ai/server-url/setting-server-urls
- Vapi Server Events / function calling: https://docs.vapi.ai/server-url/events
- Vapi Assistant Quickstart: https://docs.vapi.ai/assistants/quickstart
