-- Horário de início da rodada (HH:MM). Nulo = horário padrão (08:00).
-- Usado em rodadas excepcionais, como a Rodada 11 de 15/12/2026 às 19:00.
alter table public.rodadas add column if not exists horario text;
