const crypto = require('crypto');
const app = require('express')();

function encryptCard(number, key, iv) {
  const cipher = crypto.createCipheriv('des-ede3-cbc', key, iv);
  return cipher.update(number, 'utf8', 'hex') + cipher.final('hex');
}

const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });

app.get('/cards', (req, res) => res.json({ ready: !!keys, encryptCard: !!encryptCard }));
