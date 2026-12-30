import { requireClinicStaff } from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { updateAppointmentStatus } from './actions'

type ScheduleRow = {
  id: string
  starts_at: string
  status: string
  reason: string
  deposit_paid: boolean
  pets: { name: string; species: string }
  profiles: { full_name: string; phone: string | null }
}

export default async function ClinicPage() {
  const { clinicId } = await requireClinicStaff()

  const { data: schedule } = await createAdminClient()
    .from('appointments')
    .select(
      'id, starts_at, status, reason, deposit_paid, pets(name, species), profiles(full_name, phone)',
    )
    .eq('clinic_id', clinicId)
    .gte('starts_at', new Date().toISOString())
    .order('starts_at')
    .returns<ScheduleRow[]>()

  return (
    <main>
      <h1>Upcoming appointments</h1>
      <table>
        <tbody>
          {schedule?.map((row) => (
            <tr key={row.id}>
              <td>{new Date(row.starts_at).toLocaleString()}</td>
              <td>
                {row.pets.name} ({row.pets.species})
              </td>
              <td>
                {row.profiles.full_name} {row.profiles.phone}
              </td>
              <td>{row.reason}</td>
              <td>{row.deposit_paid ? 'Deposit paid' : 'No deposit'}</td>
              <td>
                <form action={updateAppointmentStatus}>
                  <input type="hidden" name="appointmentId" value={row.id} />
                  <select name="status" defaultValue={row.status}>
                    <option value="requested">Requested</option>
                    <option value="confirmed">Confirmed</option>
                    <option value="completed">Completed</option>
                  </select>
                  <button type="submit">Save</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  )
}
