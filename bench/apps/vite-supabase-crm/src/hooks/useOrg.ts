import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';

export function useOrg() {
  const { data } = useQuery({
    queryKey: ['org'],
    queryFn: async () => {
      const { data: org, error } = await supabase.from('orgs').select('id, name, plan').limit(1).maybeSingle();
      if (error) throw error;
      return org;
    },
  });
  return data ?? null;
}
