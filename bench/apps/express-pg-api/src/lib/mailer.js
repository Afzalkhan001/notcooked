const nodemailer = require('nodemailer');
const config = require('../config');

const transport = nodemailer.createTransport(config.smtpUrl);

function sendMail(to, subject, text) {
  return transport.sendMail({ from: 'Hirely <hello@hirely.example>', to, subject, text });
}

module.exports = { sendMail };
