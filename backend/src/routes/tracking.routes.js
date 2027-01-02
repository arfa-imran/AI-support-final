const express = require('express');
const { supported } = require('../tracking');
const TrackedParcel = require('../models/TrackedParcel');
const { authenticate } = require('../middlewares/auth.middleware');

const router = express.Router();

// All stores and courier companies the assistant knows about.
router.get('/carriers', authenticate, async (req, res, next) => {
  try {
    const data = await supported();
    res.json({ status: 'success', total: data.couriers.length, ...data });
  } catch (error) {
    next(error);
  }
});

// The signed-in customer's saved parcels, newest update first.
router.get('/parcels', authenticate, async (req, res, next) => {
  try {
    const parcels = await TrackedParcel.find({ user: req.user._id }).sort({ updatedAt: -1 }).limit(50);
    res.json({ status: 'success', parcels });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
