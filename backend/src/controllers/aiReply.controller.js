const mongoose = require('mongoose');
const Conversation = require('../models/Conversation');
const ConversationMessage = require('../models/ConversationMessage');
const Order = require('../models/Order');
const { trackingReply } = require('../tracking');
const TrackedParcel = require('../models/TrackedParcel');
const logAiAction = require('../services/logAiAction');
const { ROLES } = require('../middlewares/auth.middleware');

const SYSTEM_PROMPT = `You are a friendly customer support assistant for an online shop.
Reply in short, simple sentences.
Use only the order data given below. Never invent orders, dates, prices or policies.
You cannot create, change, cancel or refund anything, so never say that you did.
For refunds, point the customer to the Refunds page.
For a human agent, ask the customer to type "talk to a human".`;

const fail = (res, code, message) => res.status(code).json({ status: 'fail', message });

const generateAiReply = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid conversation ID format');

    const conversation = await Conversation.findById(id);
    if (!conversation) return fail(res, 404, 'Conversation not found');
    if (req.user.role === ROLES.CUSTOMER && String(conversation.customer) !== String(req.user._id)) {
      return fail(res, 403, 'You do not have permission to access this conversation');
    }

    const history = (
      await ConversationMessage.find({
        conversation: conversation._id,
        role: { $in: ['user', 'assistant'] },
        isInternal: false,
      })
        .sort({ createdAt: -1 })
        .limit(10)
    ).reverse();
    if (!history.length || history[history.length - 1].role !== 'user') {
      return fail(res, 400, 'There is no new customer message to answer');
    }

    // Tracking links and numbers are answered from courier data, never written by the AI.
    const tracked = await trackingReply(history[history.length - 1].content, {
      onFound: (parcel) =>
        TrackedParcel.updateOne({ user: conversation.customer, number: parcel.number }, { $set: parcel }, { upsert: true }),
    });
    const apiKey = process.env.GEMINI_API_KEY;
    if (!tracked && !apiKey) return fail(res, 503, 'AI is not configured');

    const orders = await Order.find({ user: conversation.customer }).sort({ createdAt: -1 }).limit(5);
    const orderText = orders.length
      ? orders
          .map((o) => `Order ${o._id}: ${(o.items || []).map((i) => i.name).join(', ')}; status ${o.status}`)
          .join('\n')
      : 'This customer has no orders.';

    const models = [
      ...new Set(
        [process.env.GEMINI_MODEL?.trim(), 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest']
          .filter(Boolean)
      ),
    ];
    const requestBody = JSON.stringify({
      systemInstruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\nOrder data:\n${orderText}` }] },
      contents: history.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
    });

    let content = tracked || '';
    let usedModel = null;
    for (const model of tracked ? [] : models) {
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: requestBody,
            signal: AbortSignal.timeout(12000),
          }
        );
        const data = await response.json();
        if (!response.ok) console.error('Gemini error', model, response.status, data.error?.message);
        content = (data.candidates?.[0]?.content?.parts || [])
          .map((p) => p.text || '')
          .join('')
          .trim()
          .slice(0, 10000);
      } catch (error) {
        console.error('Gemini request failed:', model, error.message);
      }
      if (content) {
        console.log('Gemini reply from', model);
        usedModel = model;
        break;
      }
    }

    // Clearly labelled backup answer, so the customer is never left without a reply.
    if (!content) {
      content = `(Automatic reply: the AI is busy right now.)\nYour recent orders:\n${orderText}\nTo reach a person, type "talk to a human".`;
    }

    const message = await ConversationMessage.create({
      conversation: conversation._id,
      sender: null,
      senderRole: 'assistant',
      role: 'assistant',
      content,
    });
    await Conversation.updateOne(
      { _id: conversation._id },
      { $inc: { messageCount: 1 }, $max: { lastMessageAt: message.createdAt } }
    );

    await logAiAction({
      actor: req.user._id,
      actorRole: 'assistant',
      actionName: tracked ? 'Parcel tracking reply sent' : usedModel ? 'AI reply sent' : 'AI unavailable, backup reply sent',
      category: 'conversation',
      conversation: conversation._id,
      status: tracked || usedModel ? 'succeeded' : 'failed',
      detail: tracked ? 'Handled by tracking module' : usedModel ? `Answered with ${usedModel}` : 'No Gemini model replied',
    });

    return res.status(201).json({ status: 'success', conversationMessage: message });
  } catch (error) {
    return next(error);
  }
};

module.exports = { generateAiReply };
