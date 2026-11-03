-- Cancelar confirmação deixa de promover automaticamente o primeiro da lista
-- de espera. Antes da quarta-feira (prazo da lista principal) ainda podem
-- confirmar jogadores que jogaram a última rodada e têm preferência — subir
-- alguém da espera na hora podia tomar a vaga deles. Agora a vaga só abre e
-- os admins são avisados (push); quem sobe é decidido manualmente no Admin
-- ("Promover para Lista Principal").
--
-- Mantém a mesma trava por rodada de confirmar_presenca() e o mesmo escopo
-- (só cancela a PRÓPRIA confirmação). Muda o retorno de uuid (jogador
-- promovido) para void, então precisa dropar antes de recriar.
drop function if exists public.cancelar_confirmacao(uuid);

create function public.cancelar_confirmacao(p_confirmacao_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jogador_id uuid;
  v_rodada_id uuid;
begin
  select id into v_jogador_id from jogadores where user_id = auth.uid() limit 1;
  if v_jogador_id is null then
    raise exception 'jogador_nao_encontrado';
  end if;

  select rodada_id into v_rodada_id
    from confirmacoes where id = p_confirmacao_id and jogador_id = v_jogador_id;
  if v_rodada_id is null then
    raise exception 'confirmacao_nao_encontrada_ou_nao_e_sua';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_rodada_id::text));

  delete from confirmacoes where id = p_confirmacao_id;
end;
$$;

grant execute on function public.cancelar_confirmacao(uuid) to authenticated;
