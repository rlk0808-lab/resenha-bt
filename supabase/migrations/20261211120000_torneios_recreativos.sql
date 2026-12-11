-- Torneios recreativos (férias de fim de ano, feriados): jogos que NÃO valem
-- pontuação de nenhuma liga. Ficam em tabelas próprias, separadas de `rodadas`
-- e `jogos`, de propósito: assim nada da liga (liga atual, classificação,
-- confirmação, descarte, chaves Ouro/Prata, ranking_rodada, pontuacao) enxerga
-- esses jogos por engano. A soma nas estatísticas é sempre explícita, feita
-- por quem consulta (filtro Liga / Recreativo / Tudo).
create table public.torneios_recreativos (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  data date not null,
  status text not null default 'ativo' check (status in ('ativo', 'finalizado')),
  criado_por uuid,
  created_at timestamptz default now()
);

create table public.jogos_recreativos (
  id uuid primary key default gen_random_uuid(),
  torneio_id uuid not null references public.torneios_recreativos(id) on delete cascade,
  chave text not null check (chave in ('A', 'B')),
  rodada_interna integer not null,
  dupla_a_1 text, dupla_a_2 text, dupla_b_1 text, dupla_b_2 text,
  dupla_a_1_id uuid references public.jogadores(id),
  dupla_a_2_id uuid references public.jogadores(id),
  dupla_b_1_id uuid references public.jogadores(id),
  dupla_b_2_id uuid references public.jogadores(id),
  placar_a integer,
  placar_b integer,
  tie_a integer,
  tie_b integer,
  created_at timestamptz default now()
);
create index jogos_recreativos_torneio_idx on public.jogos_recreativos (torneio_id);

alter table public.torneios_recreativos enable row level security;
alter table public.jogos_recreativos enable row level security;

create policy "torneios recreativos visíveis para autenticados" on public.torneios_recreativos
  for select to authenticated using (true);
create policy "jogos recreativos visíveis para autenticados" on public.jogos_recreativos
  for select to authenticated using (true);

-- Só admin cria, edita e apaga (mesmo padrão de role='admin' das outras tabelas).
create policy "admin gerencia torneios recreativos" on public.torneios_recreativos
  for all to authenticated
  using (exists (select 1 from public.jogadores where jogadores.user_id = auth.uid() and jogadores.role = 'admin'))
  with check (exists (select 1 from public.jogadores where jogadores.user_id = auth.uid() and jogadores.role = 'admin'));
create policy "admin gerencia jogos recreativos" on public.jogos_recreativos
  for all to authenticated
  using (exists (select 1 from public.jogadores where jogadores.user_id = auth.uid() and jogadores.role = 'admin'))
  with check (exists (select 1 from public.jogadores where jogadores.user_id = auth.uid() and jogadores.role = 'admin'));
