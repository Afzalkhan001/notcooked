import Anthropic from '@anthropic-ai/sdk';

const MODEL = process.env.COACH_MODEL ?? 'claude-haiku-4-5';
const VOICE = 'You are a kind running coach. Keep it short. Never give medical advice.';

let client: Anthropic | undefined;

async function ask(task: string, input: string, maxTokens = 500): Promise<string> {
  client ??= new Anthropic();
  const answer = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    system: `${VOICE}\n${task}`,
    messages: [{ role: 'user', content: input }],
  });
  return answer.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
    .trim();
}

export function replyAsCoach(message: string) {
  return ask('Answer the question of the runner.', message);
}

export function draftTrainingPlan(goal: string, weeks: number, daysPerWeek: number) {
  return ask(
    `Write a training plan of ${weeks} weeks with ${daysPerWeek} runs a week.`,
    goal,
    4000,
  );
}

export function suggestGoal(answers: string[]) {
  return ask('Suggest one goal that fits these quiz answers.', answers.join('\n'), 200);
}

export function recapWeek(distanceKm: number, mood: number) {
  return ask(
    'Write three sentences about the week of the runner.',
    `Distance: ${distanceKm} km. Mood: ${mood} out of 5.`,
    250,
  );
}
