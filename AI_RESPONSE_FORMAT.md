
# AI Customer Support - Response Format

The AI agent should return a structured JSON response.

## Example 1: Order Status

{
  "intent": "order_status",
  "reply": "I can help you check your order status.",
  "order_id": "ORD-1001",
  "action": {
    "type": "check_order",
    "requires_backend": true
  },
  "requires_human": false
}

## Example 2: Refund Request

{
  "intent": "refund_request",
  "reply": "I can help you check whether your order is eligible for a refund.",
  "order_id": "ORD-1001",
  "action": {
    "type": "check_refund_eligibility",
    "requires_backend": true
  },
  "requires_human": false
}

## Example 3: Human Support

{
  "intent": "human_agent",
  "reply": "I will help you connect with a support agent.",
  "order_id": null,
  "action": {
    "type": "human_handoff",
    "requires_backend": true
  },
  "requires_human": true
}
