import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { StagePicker } from '../components/StagePicker';
import { useSession } from '../hooks/useSession';
import { formatMoney } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Deal } from '../types';

const STAGES: Deal['stage'][] = ['lead', 'proposal', 'won', 'lost'];

export default function Deals() {
  const { session } = useSession();
  const queryClient = useQueryClient();

  const { data: deals = [] } = useQuery({
    queryKey: ['deals'],
    queryFn: async () => {
      const { data, error } = await supabase.from('deals').select('*').order('title');
      if (error) throw error;
      return data as Deal[];
    },
  });

  const updateDeal = useMutation({
    mutationFn: async ({ id, ...changes }: Partial<Deal> & { id: string }) => {
      const { error } = await supabase.from('deals').update(changes).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['deals'] }),
  });

  return (
    <>
      <h1>Deals</h1>
      <div className="columns">
        {STAGES.map((stage) => {
          const inStage = deals.filter((deal) => deal.stage === stage);
          const total = inStage.reduce((sum, deal) => sum + deal.value_cents, 0);
          return (
            <section key={stage}>
              <h2>
                {stage} · {formatMoney(total)}
              </h2>
              {inStage.map((deal) => (
                <article key={deal.id}>
                  <h3>{deal.title}</h3>
                  <p>{formatMoney(deal.value_cents)}</p>
                  <StagePicker value={deal.stage} onChange={(next) => updateDeal.mutate({ id: deal.id, stage: next })} />
                  {!deal.owner_id && (
                    <button onClick={() => updateDeal.mutate({ id: deal.id, owner_id: session!.user.id })}>
                      Take this deal
                    </button>
                  )}
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
