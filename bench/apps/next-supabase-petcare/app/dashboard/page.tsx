import { PhotoUploader } from '@/components/photo-uploader'
import { StatusBadge } from '@/components/status-badge'
import { SymptomChecker } from '@/components/symptom-checker'
import { requireUser } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { addPet, bookAppointment, cancelAppointment, rescheduleAppointment } from './actions'

type PetRow = {
  id: string
  name: string
  species: string
  lab_results: { id: string; test_name: string; result: string }[]
}

type AppointmentRow = {
  id: string
  starts_at: string
  status: string
  pets: { name: string }
  clinics: { name: string }
}

export default async function DashboardPage() {
  const user = await requireUser()
  const supabase = await createClient()

  const [{ data: pets }, { data: appointments }, { data: clinics }] = await Promise.all([
    supabase
      .from('pets')
      .select('id, name, species, lab_results(id, test_name, result)')
      .eq('owner_id', user.id)
      .returns<PetRow[]>(),
    supabase
      .from('appointments')
      .select('id, starts_at, status, pets(name), clinics(name)')
      .eq('owner_id', user.id)
      .order('starts_at')
      .returns<AppointmentRow[]>(),
    supabase.from('clinics').select('id, name').order('name'),
  ])

  return (
    <main>
      <h1>Your pets</h1>
      {pets?.map((pet) => (
        <section key={pet.id}>
          <h2>
            {pet.name} ({pet.species})
          </h2>
          <PhotoUploader petId={pet.id} />
          <ul>
            {pet.lab_results.map((lab) => (
              <li key={lab.id}>
                {lab.test_name}: {lab.result}
              </li>
            ))}
          </ul>
          <form action={bookAppointment}>
            <input type="hidden" name="petId" value={pet.id} />
            <select name="clinicId" required>
              {clinics?.map((clinic) => (
                <option key={clinic.id} value={clinic.id}>
                  {clinic.name}
                </option>
              ))}
            </select>
            <input type="datetime-local" name="startsAt" required />
            <input name="reason" placeholder="Reason for visit" required />
            <button type="submit">Book</button>
          </form>
        </section>
      ))}

      <form action={addPet}>
        <input name="name" placeholder="Name" required />
        <input name="species" placeholder="Species" required />
        <button type="submit">Add pet</button>
      </form>

      <h1>Appointments</h1>
      <ul>
        {appointments?.map((appointment) => (
          <li key={appointment.id}>
            {appointment.pets.name} at {appointment.clinics.name},{' '}
            {new Date(appointment.starts_at).toLocaleString()}
            <StatusBadge status={appointment.status} />
            <form action={rescheduleAppointment}>
              <input type="hidden" name="appointmentId" value={appointment.id} />
              <input type="hidden" name="returnTo" value="/dashboard" />
              <input type="datetime-local" name="startsAt" required />
              <button type="submit">Reschedule</button>
            </form>
            <form action={cancelAppointment}>
              <input type="hidden" name="appointmentId" value={appointment.id} />
              <button type="submit">Cancel</button>
            </form>
          </li>
        ))}
      </ul>

      <SymptomChecker />
    </main>
  )
}
