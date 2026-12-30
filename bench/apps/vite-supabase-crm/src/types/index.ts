export type Contact = {
  id: string;
  org_id: string;
  name: string;
  email: string | null;
  company: string | null;
  created_at: string;
};

export type Deal = {
  id: string;
  org_id: string;
  contact_id: string;
  owner_id: string | null;
  title: string;
  value_cents: number;
  stage: 'lead' | 'proposal' | 'won' | 'lost';
};

export type Note = {
  id: string;
  contact_id: string;
  body: string;
  created_at: string;
};
