const mongoose = require('mongoose');

const knowledgeArticleSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, 'Article title is required'],
      trim: true,
    },
    content: {
      type: String,
      required: [true, 'Article content is required'],
    },
    category: {
      type: String,
      required: [true, 'Category is required'],
      trim: true,
      index: true,
    },
    tags: {
      type: [String],
      default: [],
      index: true,
    },
    source: {
      type: String,
      trim: true,
      default: null,
    },
    status: {
      type: String,
      enum: {
        values: ['draft', 'published', 'archived'],
        message: '{VALUE} is not a valid article status',
      },
      default: 'draft',
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// Text index for search functionality across title, content, and tags
knowledgeArticleSchema.index({ title: 'text', content: 'text', tags: 'text' });

// Prevent recompilation of model if already compiled
const KnowledgeArticle =
  mongoose.models.KnowledgeArticle || mongoose.model('KnowledgeArticle', knowledgeArticleSchema);

module.exports = KnowledgeArticle;
