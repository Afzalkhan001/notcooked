import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import type { ChatTurn } from '../lib/coach';
import { formatPrice } from '../lib/pricing';
import { callApi, supabase } from '../lib/supabaseBrowser';

const DAY_PASS_CENTS = 1500;

interface Plan { id: string; name: string; price_cents: number }
interface Trainer { id: string; name: string; bio: string; hourly_rate_cents: number }
interface ClubClass { id: string; title: string; coach_name: string; starts_at: string; places_left: number }
interface Schedule { classes: ClubClass[]; loadedAt: string; outdated: boolean }

export default function Home() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [trainers, setTrainers] = useState<Trainer[]>([]);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [occupancy, setOccupancy] = useState<{ inside: number; capacity: number } | null>(null);
  const [tip, setTip] = useState('');
  const [chat, setChat] = useState<ChatTurn[]>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const fail = (err: Error) => setNotice(err.message);
    supabase.from('membership_plans').select('*').order('price_cents').then(({ data }) => setPlans(data ?? []));
    supabase.from('trainers').select('id, name, bio, hourly_rate_cents').then(({ data }) => setTrainers(data ?? []));
    callApi<Schedule>('/api/classes').then(setSchedule).catch(fail);
    callApi<{ inside: number; capacity: number }>('/api/occupancy').then(setOccupancy).catch(fail);
  }, []);

  async function run(action: () => Promise<void>) {
    setNotice('');
    try {
      await action();
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  const pay = (path: string, body: unknown) =>
    run(async () => {
      const { url } = await callApi<{ url: string }>(path, body);
      window.location.href = url;
    });

  const book = (classId: string) =>
    run(async () => {
      await callApi('/api/classes', { classId });
      setNotice("You're booked! We'll text you a confirmation.");
    });

  const loadTip = (goal: string) =>
    run(async () => {
      const { data, error } = await supabase.functions.invoke('workout-tip', { body: { goal } });
      if (error) throw error;
      setTip(data.tip);
    });

  const ask = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const question = String(new FormData(form).get('question'));
    return run(async () => {
      const history: ChatTurn[] = [...chat, { role: 'user', content: question }];
      const { reply } = await callApi<{ reply: string }>('/api/coach/chat', { history });
      setChat([...history, { role: 'assistant', content: reply }]);
      form.reset();
    });
  };

  const contact = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    return run(async () => {
      await callApi('/api/contact', Object.fromEntries(new FormData(form)));
      setNotice('Thanks, we got your message and will reply by email.');
      form.reset();
    });
  };

  return (
    <main>
      <h1>Harbor Street FitClub</h1>
      <Link href="/account">My account</Link>
      {notice && <p role="status">{notice}</p>}
      {occupancy && <p>{occupancy.inside} of {occupancy.capacity} people in the club right now</p>}

      <h2>Classes</h2>
      {schedule?.outdated && <p>Last updated {new Date(schedule.loadedAt).toLocaleString()}. Places may have changed.</p>}
      <ul>
        {schedule?.classes.map((item) => (
          <li key={item.id}>
            {item.title} with {item.coach_name}, {new Date(item.starts_at).toLocaleString()} ({item.places_left} places left)
            <button onClick={() => book(item.id)}>Book</button>
          </li>
        ))}
      </ul>

      <h2>Join</h2>
      {plans.map((plan) => (
        <button key={plan.id} onClick={() => pay('/api/checkout', { plan: plan.id })}>
          {plan.name}: {formatPrice(plan.price_cents)} a month
        </button>
      ))}
      {[1, 2, 4].map((people) => (
        <button key={people} onClick={() => pay('/api/day-pass', { people, total: people * DAY_PASS_CENTS })}>
          Day pass for {people}: {formatPrice(people * DAY_PASS_CENTS)}
        </button>
      ))}
      <button onClick={() => pay('/api/checkout', { kind: 'donation', amount: 20 })}>
        Give $20 to the youth programme
      </button>

      <h2>Personal training</h2>
      {trainers.map((trainer) => (
        <article key={trainer.id}>
          <h3>{trainer.name}</h3>
          <p>{trainer.bio}</p>
          <button
            onClick={() => pay('/api/training', { trainerId: trainer.id, hours: 1, rate: trainer.hourly_rate_cents / 100 })}
          >
            Book an hour for {formatPrice(trainer.hourly_rate_cents)}
          </button>
        </article>
      ))}

      <h2>Tip of the day</h2>
      <button onClick={() => loadTip('strength')}>Strength</button>
      <button onClick={() => loadTip('mobility')}>Mobility</button>
      {tip && <p>{tip}</p>}

      <h2>Ask us anything</h2>
      {chat.map((turn, index) => <p key={index}><b>{turn.role === 'user' ? 'You' : 'Coach'}:</b> {turn.content}</p>)}
      <form onSubmit={ask}>
        <input name="question" maxLength={1000} required />
        <button>Ask</button>
      </form>

      <h2>Contact</h2>
      <form onSubmit={contact}>
        <input name="name" placeholder="Name" required />
        <input name="email" type="email" placeholder="Email" required />
        <textarea name="message" placeholder="Message" required />
        <button>Send</button>
      </form>
    </main>
  );
}
