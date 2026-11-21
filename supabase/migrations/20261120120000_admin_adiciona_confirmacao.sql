-- Admin coloca um jogador (ex: atleta recém-criado, sem acesso ao app) na
-- lista de uma rodada. A policy de INSERT de `confirmacoes` só deixa o
-- jogador inserir a PRÓPRIA confirmação, então o admin precisa passar por
-- uma função SECURITY DEFINER — mesmo padrão de confirmar_presenca() e
-- cancelar_confirmacao(), com a mesma trava por rodada.
--
-- Não mexe em jogos: se a rodada já foi sorteada, quem entra aqui só entra
-- na lista (a troca nos jogos continua sendo feita à parte).
create or replace function public.admin_adicionar_confirmacao(
  p_jogador_id uuid,
  p_rodada_id uuid,
  p_status text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from jogadores where user_id = auth.uid() and role = 'admin') then
    raise exception 'apenas_admin';
  end if;
  if p_status not in ('confirmado', 'espera') then
    raise exception 'status_invalido';
  end if;
  if not exists (select 1 from jogadores where id = p_jogador_id) then
    raise exception 'jogador_nao_encontrado';
  end if;
  if not exists (select 1 from rodadas where id = p_rodada_id) then
    raise exception 'rodada_nao_encontrada';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_rodada_id::text));

  if exists (select 1 from confirmacoes where jogador_id = p_jogador_id and rodada_id = p_rodada_id) then
    raise exception 'ja_esta_na_lista';
  end if;

  insert into confirmacoes (jogador_id, rodada_id, status)
    values (p_jogador_id, p_rodada_id, p_status)
    returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.admin_adicionar_confirmacao(uuid, uuid, text) from public, anon;
grant execute on function public.admin_adicionar_confirmacao(uuid, uuid, text) to authenticated;
