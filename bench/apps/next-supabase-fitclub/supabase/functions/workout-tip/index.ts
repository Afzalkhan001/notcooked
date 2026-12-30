const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('SITE_URL') ?? 'http://localhost:3000',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const GOALS = ['strength', 'weight loss', 'mobility', 'running'];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

async function writeTip(goal: string): Promise<string> {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': Deno.env.get('ANTHROPIC_API_KEY') ?? '',
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5',
      max_tokens: 200,
      system: 'You are a friendly gym coach. Give one short, safe training tip in two sentences.',
      messages: [{ role: 'user', content: `My goal is ${goal}.` }],
    }),
  });
  if (!response.ok) {
    throw new Error(`Tip request failed with ${response.status}`);
  }
  const message = await response.json();
  return message.content[0].text;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const { goal } = await req.json().catch(() => ({ goal: null }));
  if (!GOALS.includes(goal)) {
    return json({ error: 'Pick one of the goals' }, 400);
  }

  try {
    return json({ tip: await writeTip(goal) });
  } catch (err) {
    console.error(err);
    return json({ error: 'No tip right now, please try again later' }, 502);
  }
});
