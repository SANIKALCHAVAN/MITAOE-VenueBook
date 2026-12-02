alter table public.bookings
  add column if not exists required_facilities text[] not null default '{}';
