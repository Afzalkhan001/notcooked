import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';

export default async function HomePage() {
  const supabase = await createClient();
  const { data: salons } = await supabase
    .from('salons')
    .select('id, name, slug, city')
    .eq('published', true)
    .order('name');

  return (
    <>
      <h1>Find a salon</h1>
      <ul>
        {salons?.map((salon) => (
          <li key={salon.id}>
            <Link href={`/salons/${salon.slug}`}>{salon.name}</Link> · {salon.city}
          </li>
        ))}
      </ul>
    </>
  );
}
