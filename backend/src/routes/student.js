const router = require('express').Router();
const { protect, orgContext, requireOrgRole } = require('../middleware/auth');

router.use(protect, orgContext, requireOrgRole('participant'));
router.get('/profile', (req, res) => res.json({ user: req.user }));

module.exports = router;
