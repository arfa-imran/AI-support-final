
# AI Customer Support - Test Cases

## Project Testing Overview
The AI Customer Support system was tested using demo order data and
frontend keyword-based intent detection.

Testing covered order enquiries, refund requests, return requests,
delivery issues, support tickets, human support requests and error cases.

## Test Case 1: Order Status
Input: Where is ORD-1001?
Expected Intent: order_status
Expected Action: check_order
Expected Result: Display order status and delivery delay.
Status: PASS

## Test Case 2: Refund Request
Input: I want a refund for ORD-1001.
Expected Intent: refund_request
Expected Action: check_refund_eligibility
Expected Result: Create refund request if eligible.
Status: PASS

## Test Case 3: Return Request
Input: I want to return ORD-1002.
Expected Intent: return_request
Expected Action: Check return request.
Expected Result: Identify the return request and explain that eligibility requires support confirmation.
Status: PASS

## Test Case 4: Delivery Issue
Input: My parcel is delayed.
Expected Intent: delivery_issue
Expected Action: check_order
Expected Result: Ask for order ID and display verified demo order information.
Status: PASS

## Test Case 5: Support Ticket
Input: My headphones are damaged. I need help.
Expected Intent: support_ticket
Expected Action: create_ticket
Expected Result: Create a support ticket and display its ID.
Status: PASS

## Test Case 6: Human Support
Input: I want to talk to a human agent.
Expected Intent: human_agent
Expected Action: human_handoff
Expected Result: Explain that a human support request needs staff confirmation.
Status: PASS (Detection only)

## Test Case 7: General Question
Input: What payment methods do you accept?
Expected Intent: general_question
Expected Action: none
Expected Result: Display a general support response.
Status: PASS

## Test Case 8: Missing Order ID
Input: Where is my order?
Expected Intent: order_status
Expected Behaviour: Ask customer for order ID.
Status: PASS

## Test Case 9: Invalid Order ID
Input: Where is ORD-9999?
Expected Intent: order_status
Expected Behaviour: Inform customer that the order cannot be found.
Status: PASS

## Test Case 10: Duplicate Refund
Input: I want a refund for ORD-1001 (refund already requested).
Expected Intent: refund_request
Expected Behaviour: Prevent a duplicate refund request.
Status: PASS

## Test Case 11: Refund Not Eligible
Input: I want a refund for ORD-1004.
Expected Behaviour: Reject refund because the order was delivered outside the 7-day refund window.
Status: PASS

## Test Case 12: Eligible Refund
Input: I want a refund for ORD-1002.
Expected Behaviour: Create a refund request because delivery was within the 7-day window.
Status: PASS

## Test Case 13: AI Action Log
Expected Behaviour:
- Record order checking actions.
- Record refund creation actions.
- Record support ticket creation actions.
Status: PASS

## Testing Limitations
- Current frontend uses local demo data and keyword-based intent detection.
- Actual Gemini API integration is pending backend integration.
- Human handoff is not connected to a real support agent.
- Return eligibility is not yet verified by a backend service.
- Refund and ticket records are currently stored in local demo state.

## Conclusion
The frontend demo successfully passed the listed functional tests.
Backend integration and real Gemini AI testing are still required.
