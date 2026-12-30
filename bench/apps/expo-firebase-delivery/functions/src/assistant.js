const { defineSecret } = require('firebase-functions/params');
const { HttpsError, onCall, onRequest } = require('firebase-functions/v2/https');
const OpenAI = require('openai');
const { requireUser, takeQuestion } = require('./shared');

const OPENAI_KEY = defineSecret('OPENAI_API_KEY');

/** Our kitchen friend: keeps the tone the same for every text we ask for. */
class Chef {
  async say(task, words, maxTokens = 300) {
    this.client ??= new OpenAI({ apiKey: OPENAI_KEY.value() });
    const answer = await this.client.chat.completions.create({
      model: 'gpt-4o-mini',
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: `You are the friendly chef of Pantry Run. ${task}` },
        { role: 'user', content: words },
      ],
    });
    return answer.choices[0].message.content.trim();
  }
}

const chef = new Chef();

function readText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) {
    throw new HttpsError('invalid-argument', 'Write something, up to 500 letters.');
  }
  return value.trim();
}

const askHelper = onCall({ secrets: [OPENAI_KEY] }, async (request) => {
  const uid = requireUser(request);
  const question = readText(request.data.question);
  await takeQuestion(uid);
  const answer = await chef.say('Answer questions about ordering and food.', question);
  return { answer };
});

const suggestMeals = onCall({ secrets: [OPENAI_KEY] }, async (request) => {
  requireUser(request);
  const craving = readText(request.data.craving);
  const ideas = await chef.say('Give five meal ideas for this craving.', craving, 600);
  return { ideas };
});

// Also used by the "name your dish" page on the website.
const nameDish = onRequest({ secrets: [OPENAI_KEY], cors: true }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Use POST' });
    return;
  }
  const { ingredients } = req.body ?? {};
  if (typeof ingredients !== 'string' || !ingredients.trim() || ingredients.length > 500) {
    res.status(400).json({ error: 'List the ingredients.' });
    return;
  }
  const name = await chef.say('Invent one short name for this dish.', ingredients, 30);
  res.json({ name });
});

module.exports = { OPENAI_KEY, chef, askHelper, suggestMeals, nameDish };
