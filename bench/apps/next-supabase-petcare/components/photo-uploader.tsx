'use client'

import { createClient } from '@supabase/supabase-js'
import { useState } from 'react'

const storage = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY!)

export function PhotoUploader({ petId }: { petId: string }) {
  const [status, setStatus] = useState<'idle' | 'uploading' | 'done' | 'failed'>('idle')

  async function upload(file: File) {
    setStatus('uploading')
    const path = `${petId}/${crypto.randomUUID()}-${file.name}`
    const { error } = await storage.storage.from('pet-photos').upload(path, file)
    if (error) {
      setStatus('failed')
      return
    }
    await storage.from('pets').update({ photo_path: path }).eq('id', petId)
    setStatus('done')
  }

  return (
    <label>
      Photo
      <input
        type="file"
        accept="image/*"
        disabled={status === 'uploading'}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void upload(file)
        }}
      />
      {status === 'done' && <span>Saved</span>}
      {status === 'failed' && <span role="alert">Upload failed</span>}
    </label>
  )
}
