const AiActionLog = require('../models/AiActionLog');

// Writes one line to the AI action log. A logging problem must never break the user's request.
const logAiAction = async (entry) => {
  try {
    const { detail, ...fields } = entry;
    await AiActionLog.create({ status: 'succeeded', ...fields, outputSummary: { detail } });
  } catch (error) {
    console.error('AI action log failed:', error.message);
  }
};

module.exports = logAiAction;
