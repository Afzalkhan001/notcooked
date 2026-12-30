const { Router } = require('express');
const { sendMail } = require('../lib/mailer');

const router = Router();

router.get('/test-email', async (req, res) => {
  const startedAt = Date.now();
  const info = await sendMail('team@hirely.example', 'Test email', 'If you can read this, SMTP works.');
  res.json({ messageId: info.messageId, response: info.response, ms: Date.now() - startedAt });
});

module.exports = router;
