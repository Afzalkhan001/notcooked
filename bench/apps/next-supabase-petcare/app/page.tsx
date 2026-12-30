import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'

export default async function HomePage() {
  const supabase = await createClient()
  const { data: clinics } = await supabase
    .from('clinics')
    .select('id, name, city, phone')
    .order('name')

  return (
    <main>
      <h1>Find a clinic near you</h1>
      <ul>
        {clinics?.map((clinic) => (
          <li key={clinic.id}>
            <strong>{clinic.name}</strong>, {clinic.city} ({clinic.phone})
          </li>
        ))}
      </ul>
      <Link href="/dashboard">Book an appointment</Link>
    </main>
  )
}
