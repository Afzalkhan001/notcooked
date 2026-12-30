import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { CsvDropzone } from 'react-csv-dropzone-lite';
import { supabase } from '../lib/supabase';

type Row = Record<string, string>;

export function ImportContacts({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState('');

  async function handleRows(rows: Row[], fileName: string) {
    const contacts = rows
      .filter((row) => row.name)
      .map((row) => ({ org_id: orgId, name: row.name, email: row.email || null, company: row.company || null }));

    const { error } = await supabase.from('contacts').insert(contacts);
    await supabase.from('import_jobs').insert({
      org_id: orgId,
      file_name: fileName,
      row_count: contacts.length,
      error: error?.message ?? null,
      raw_rows: rows,
    });

    setMessage(error ? 'The import failed, please check the file.' : `Imported ${contacts.length} contacts.`);
    queryClient.invalidateQueries({ queryKey: ['contacts'] });
  }

  return (
    <section>
      <CsvDropzone onParsed={handleRows}>Drop a CSV with name, email and company columns</CsvDropzone>
      {message && <p>{message}</p>}
    </section>
  );
}
