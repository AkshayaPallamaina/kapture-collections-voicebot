require("dotenv").config();

const express = require("express");
const app = express();

app.use(express.json({ limit: "100kb" }));

const PORT = process.env.PORT || 3000;

const ACCOUNT = {
  account_id: "ACC-88392",
  customer_name: "Rahul Sharma",
  overdue_amount: 8499,
  dpd: 12
};

function safeLogArgs(args) {
  const copy = { ...(args || {}) };
  if (copy.verification_code) {
    copy.verification_code = "***MASKED***";
  }
  if (copy.notes && copy.notes.length > 250) {
    copy.notes = copy.notes.slice(0, 250) + "...";
  }
  return copy;
}

function makeId(prefix) {
  return `${prefix}-${Math.floor(1000 + Math.random() * 9000)}`;
}

function normalizeToolCalls(message) {
  // Support the common Vapi custom-tool webhook shape and the
  // toolCallList/toolWithToolCallList shape shown in current docs.
  if (Array.isArray(message?.toolCalls)) {
    return message.toolCalls.map(tc => ({
      id: tc.id,
      name: tc.function?.name,
      arguments: typeof tc.function?.arguments === "string"
        ? JSON.parse(tc.function.arguments || "{}")
        : (tc.function?.arguments || {})
    }));
  }

  if (Array.isArray(message?.toolCallList)) {
    return message.toolCallList.map(tc => ({
      id: tc.id || tc.toolCall?.id,
      name: tc.name || tc.toolCall?.name,
      arguments: tc.parameters || tc.toolCall?.parameters || {}
    }));
  }

  if (Array.isArray(message?.toolWithToolCallList)) {
    return message.toolWithToolCallList.map(item => ({
      id: item.toolCall?.id,
      name: item.name || item.toolCall?.name,
      arguments: item.toolCall?.parameters || {}
    }));
  }

  return [];
}

function executeTool(name, args) {
  switch (name) {
    case "verify_customer": {
      // Demo-only verification values.
      const verified =
        args.account_id === ACCOUNT.account_id &&
        ["1234", "1995"].includes(String(args.verification_code));

      return verified
        ? {
            verified: true,
            message: "Identity verified successfully."
          }
        : {
            verified: false,
            message: "Verification failed. Do not disclose account details."
          };
    }

    case "log_promise_to_pay":
      return {
        success: true,
        ptp_id: makeId("PTP"),
        confirmed_date: args.ptp_date,
        amount: Number(args.amount)
      };

    case "send_payment_link":
      return {
        success: true,
        link_sent: true,
        channel: args.channel,
        message: `Mock payment link sent via ${args.channel}.`
      };

    case "escalate_to_agent":
      return {
        success: true,
        escalation_id: makeId("ESC"),
        reason: args.reason,
        message: "Case queued for human-agent review."
      };

    case "mark_disposition":
      return {
        success: true,
        disposition_logged: args.status,
        timestamp: new Date().toISOString()
      };

    default:
      return {
        success: false,
        error: `Unknown tool: ${name}`
      };
  }
}

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "kapture-maya-mock-server"
  });
});

app.post("/webhook", (req, res) => {
  try {
    const message = req.body?.message;

    if (!message) {
      return res.status(200).json({ status: "acknowledged" });
    }

    if (message.type !== "tool-calls") {
      return res.status(200).json({ status: "acknowledged" });
    }

    const calls = normalizeToolCalls(message);

    if (calls.length === 0) {
      return res.status(200).json({ results: [] });
    }

    const results = calls.map(call => {
      console.log("[Tool Call]", call.name, safeLogArgs(call.arguments));

      let result;
      try {
        result = executeTool(call.name, call.arguments);
      } catch (err) {
        result = {
          success: false,
          error: "Tool execution failed."
        };
        console.error("[Tool Error]", err.message);
      }

      return {
        toolCallId: call.id,
        result: JSON.stringify(result)
      };
    });

    // Vapi expects HTTP 200 and a results array with string results.
    return res.status(200).json({ results });
  } catch (err) {
    console.error("[Webhook Error]", err.message);
    return res.status(200).json({
      results: [
        {
          toolCallId: req.body?.message?.toolCalls?.[0]?.id || "unknown",
          result: JSON.stringify({
            success: false,
            error: "Webhook processing error."
          })
        }
      ]
    });
  }
});

app.listen(PORT, () => {
  console.log(`Maya mock webhook server running on port ${PORT}`);
});
