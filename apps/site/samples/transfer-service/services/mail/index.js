const app = require('express')();

app.get('/payments', (req, res) => res.json([]));
app.get('/invoices', (req, res) => res.json([]));
