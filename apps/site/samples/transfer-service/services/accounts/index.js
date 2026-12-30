const app = require('express')();

app.get('/accounts', (req, res) => res.json([]));
app.get('/balances', (req, res) => res.json([]));
