import OpenAI from 'openai';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

const CLUB_INFO =
  'You answer questions about Harbor Street FitClub. Open 6am to 10pm every day. ' +
  'Memberships start at $29 a month and day passes are $15. Keep answers under 80 words.';

export class CoachService {
  constructor(private readonly client: Pick<OpenAI, 'chat'>) {}

  answer(history: ChatTurn[]): Promise<string> {
    return this.complete(CLUB_INFO, history.slice(-6));
  }

  weekPlan(goal: string, daysPerWeek: number): Promise<string> {
    return this.complete('You are a careful personal trainer. Write simple weekly plans for beginners.', [
      { role: 'user', content: `Goal: ${goal}. Training days per week: ${daysPerWeek}.` },
    ]);
  }

  private async complete(system: string, messages: ChatTurn[]): Promise<string> {
    const completion = await this.client.chat.completions.create({
      model: 'gpt-4o-mini',
      max_tokens: 600,
      messages: [{ role: 'system', content: system }, ...messages],
    });
    const text = completion.choices[0]?.message.content;
    if (!text) throw new Error('The coach returned an empty answer');
    return text;
  }
}

let shared: CoachService | null = null;

export function getCoach(): CoachService {
  shared ??= new CoachService(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }));
  return shared;
}
