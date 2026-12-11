  import { useState, useEffect } from "react";
  import { supabase } from "../lib/supabase";
  import { VAGAS_LISTA_PRINCIPAL, FORMATOS_RODADA } from "../lib/constants";
  import { buscarClassificacaoTemporadaAtual, buscarLigaAtual } from "../lib/temporada";
  import { acessivelClique } from "../lib/a11y";
  import { gerarSorteioQualify } from "../lib/sorteioQualify";
  import { proximoSabadoISO } from "../lib/prazo";
  import { nomeRodada, calcularRankingQualify, alvoOuroPorTotal } from "../lib/rodada";
  import { enviarPush } from "../lib/notificar";
  import { buscarPunicoesLiga, contarAtrasos, suspensaoAtiva } from "../lib/punicoes";

  const PONTOS_OURO = [25, 22, 20, 18, 16, 14, 12, 10, 8, 8, 8, 8];
  // 12ª rodada = última da temporada — pontuação da liga vale em dobro
  // (Regulamento: "12ª Rodada — Pontuação dobrada / Divisão normal entre
  // Ouro e Prata"). Mesmo padrão de número fixo já usado pras especiais
  // (rodada 4 e 8, ver criação da próxima rodada em salvarPontuacao).
  // Rodadas especiais (formato normal, pontuação dobrada e tabela única de
  // colocação para Ouro e Prata) — ver calcularRankingLocal. Não usa mais
  // `tipo: "especial"` (draft de times), que continua no código intacto
  // para uma liga futura que queira voltar a usar esse formato.
  const RODADAS_ESPECIAIS = [4, 8, 12];

  // Estrutura fixa do chaveamento (índices 0-11 = slots J1-J12)
  // Formato por rodada: [a1, a2, b1, b2] = dupla(a1,a2) x dupla(b1,b2)
  const ESTRUTURA_CHAVE = [
    // Rodada 1
    [[0,8,  1,2],  [3,5,  7,10], [4,11, 6,9]],
    // Rodada 2
    [[0,5,  4,6],  [1,9,  2,7],  [3,10, 8,11]],
    // Rodada 3
    [[0,1,  5,10], [2,4,  3,11], [6,8,  7,9]],
    // Rodada 4
    [[0,11, 7,8],  [1,10, 4,9],  [2,3,  5,6]],
  ];

  // Estrutura fixa para 8 jogadores (Prata do formato 20) — 4 rodadas de 2 jogos,
  // todo mundo joga todas as rodadas, nunca repete parceiro e nenhum adversário
  // se repete mais de 2 vezes.
  const ESTRUTURA_CHAVE_8 = [
    [[7,0,  1,6], [2,5,  3,4]],
    [[7,1,  4,5], [2,0,  3,6]],
    [[7,2,  4,0], [3,1,  5,6]],
    [[7,3,  6,0], [4,2,  5,1]],
  ];

  // Estrutura fixa para 16 jogadores — sem repetir parceiro nem adversário
  const ESTRUTURA_CHAVE_16 = [
    // Rodada 1
    [[0,1,2,3], [4,5,6,7], [8,9,10,11], [12,13,14,15]],
    // Rodada 2
    [[0,4,8,12], [1,5,9,13], [2,6,10,14], [3,7,11,15]],
    // Rodada 3
    [[0,5,10,15], [1,4,11,14], [2,7,8,13], [3,6,9,12]],
    // Rodada 4
    [[0,6,11,13], [1,7,10,12], [2,4,9,15], [3,5,8,14]],
  ];

  function gerarSorteio(jogadores) {
    const n = jogadores?.length;
    if (!jogadores || (n !== 8 && n !== 12 && n !== 16)) {
      console.error(`gerarSorteio: esperava 8, 12 ou 16 jogadores, recebeu ${n}`);
      return null;
    }
    const slots = [...jogadores].sort(() => Math.random() - 0.5);
    const estrutura = n === 16 ? ESTRUTURA_CHAVE_16 : n === 8 ? ESTRUTURA_CHAVE_8 : ESTRUTURA_CHAVE;
    const rodadas = estrutura.map(rodada =>
      rodada.map(([a1, a2, b1, b2]) => [slots[a1], slots[a2], slots[b1], slots[b2]])
    );
    const temInvalido = rodadas.some(r => r.some(([a1,a2,b1,b2]) => !a1 || !a2 || !b1 || !b2));
    if (temInvalido) {
      console.error('gerarSorteio: jogos com jogadores undefined');
      return null;
    }
    return rodadas;
  }

  export default function Admin({ session }) {
    const [abaAtiva, setAbaAtiva] = useState("jogos");
  const [formatoRodada, setFormatoRodada] = useState(() => {
    try {
      const salvo = localStorage.getItem('resenha_formato_rodada')
      return salvo ? JSON.parse(salvo) : { label: String(VAGAS_LISTA_PRINCIPAL), ouro: VAGAS_LISTA_PRINCIPAL / 2, prata: VAGAS_LISTA_PRINCIPAL / 2, total: VAGAS_LISTA_PRINCIPAL }
    } catch { return { label: String(VAGAS_LISTA_PRINCIPAL), ouro: VAGAS_LISTA_PRINCIPAL / 2, prata: VAGAS_LISTA_PRINCIPAL / 2, total: VAGAS_LISTA_PRINCIPAL } }
  });

  function setFormatoRodadaPersistido(f) {
    setFormatoRodada(f)
    localStorage.setItem('resenha_formato_rodada', JSON.stringify(f))
  }
    const [rodadas, setRodadas] = useState([]);
    const [rodadaSelecionada, setRodadaSelecionada] = useState(null);
    const [localEdit, setLocalEdit] = useState("");
    const [salvandoLocal, setSalvandoLocal] = useState(false);
    const [processandoRodada, setProcessandoRodada] = useState(false);
    const [jogadores, setJogadores] = useState([]);
    const [jogos, setJogos] = useState([]);
    const [chaveAtiva, setChaveAtiva] = useState("ouro");
    const [loading, setLoading] = useState(false);
    const [salvando, setSalvando] = useState(false);
    const [calculando, setCalculando] = useState(false);
    const [rankingPreview, setRankingPreview] = useState(null);
    const [sorteioPreview, setSorteioPreview] = useState(null);
    const [modalSubst, setModalSubst] = useState(false);
    const [substAusente, setSubstAusente] = useState("");
    const [substReserva, setSubstReserva] = useState("");
    const [substProcessando, setSubstProcessando] = useState(false);
    const [timesEspecial, setTimesEspecial] = useState({ time_a: [], time_b: [] });
    const [salvandoSorteio, setSalvandoSorteio] = useState(false);
    const [fechandoLista, setFechandoLista] = useState(false);
    const [previewFechamento, setPreviewFechamento] = useState(null);
    const [previewFechamentoQualify, setPreviewFechamentoQualify] = useState(null);
    const [novoJogo, setNovoJogo] = useState({
      dupla_a_1: "", dupla_a_2: "", dupla_b_1: "", dupla_b_2: "", placar_a: "", placar_b: "",
    });
    const [editandoId, setEditandoId] = useState(null);
    const [placaresInline, setPlacaresInline] = useState({});
    const [convites, setConvites] = useState([]);
    const [loadingConvites, setLoadingConvites] = useState(false);
    const [gerandoConvite, setGerandoConvite] = useState(false);
    const [pendentes, setPendentes] = useState([]);
    const [loadingPendentes, setLoadingPendentes] = useState(false);
    const [aprovando, setAprovando] = useState(null);
    const [vinculacoes, setVinculacoes] = useState({});
    const [atletas, setAtletas] = useState([]);
    const [loadingAtletas, setLoadingAtletas] = useState(false);
    const [novoAtletaNome, setNovoAtletaNome] = useState("");
    const [novoAtletaChave, setNovoAtletaChave] = useState("prata");
    const [criandoAtleta, setCriandoAtleta] = useState(false);
    const [novoAtletaLista, setNovoAtletaLista] = useState("nenhuma"); // nenhuma | confirmado | espera
    const [punicoes, setPunicoes] = useState([]);
    const [loadingPunicoes, setLoadingPunicoes] = useState(false);
    const [processandoPunicaoId, setProcessandoPunicaoId] = useState(null);
    const [listaEsperaAdmin, setListaEsperaAdmin] = useState([]);
    const [promovendo, setPromovendo] = useState(false);
    const [mensagem, setMensagem] = useState(null);
    const [verEncerrarTemporada, setVerEncerrarTemporada] = useState(false);
    const [novaLigaNome, setNovaLigaNome] = useState("");
    const [resetarChaveNovaLiga, setResetarChaveNovaLiga] = useState(true);
    const [encerrandoTemporada, setEncerrandoTemporada] = useState(false);
    const [confirmandoEncerramento, setConfirmandoEncerramento] = useState(false);

    useEffect(() => { carregarRodadas(); carregarJogadores(); }, []);
    useEffect(() => {
      if (rodadaSelecionada) {
        setLocalEdit(rodadaSelecionada.local || "");
        carregarJogos();
        carregarListaEspera();
        if (rodadaSelecionada.tipo === "especial") {
          supabase.from("confirmacoes")
            .select("*, jogadores(nome)")
            .eq("rodada_id", rodadaSelecionada.id)
            .eq("status", "confirmado")
            .then(({ data }) => {
              // Carrega times já salvos no banco
              const ta = (data || []).filter(c => c.time === "time_a").map(c => c.jogadores?.nome).filter(Boolean);
              const tb = (data || []).filter(c => c.time === "time_b").map(c => c.jogadores?.nome).filter(Boolean);
              setTimesEspecial({ time_a: ta, time_b: tb });
            });
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rodadaSelecionada, chaveAtiva]);
    useEffect(() => { if (abaAtiva === "convites") carregarConvites(); }, [abaAtiva]);
    useEffect(() => { if (abaAtiva === "aprovacoes") carregarPendentes(); }, [abaAtiva]);
    useEffect(() => { if (abaAtiva === "atletas") carregarAtletas(); }, [abaAtiva]);
    useEffect(() => { if (abaAtiva === "punicoes") { carregarAtletas(); carregarPunicoes(); } }, [abaAtiva]);

    function mostrarMensagem(texto, tipo = "sucesso") {
      setMensagem({ texto, tipo });
      setTimeout(() => setMensagem(null), 5000);
    }

    async function carregarRodadas() {
      // Só a liga atual — sem isso, depois de uma virada de temporada o seletor
      // misturaria rodadas de ligas diferentes (numero reinicia a cada liga nova)
      const liga = await buscarLigaAtual();
      let query = supabase.from("rodadas").select("*").order("numero", { ascending: true });
      if (liga) query = query.eq("liga", liga);
      const { data } = await query;
      setRodadas(data || []);
      if (data && data.length > 0) {
        // Preserva a rodada que o admin já tinha selecionado (só reidrata os
        // dados dela) — sem isso, qualquer ação (salvar local, cancelar sorteio
        // etc.) recarrega a lista e joga a seleção de volta pra rodada ativa,
        // mesmo que o admin estivesse mexendo em outra rodada.
        setRodadaSelecionada(prev => {
          const atualizada = prev && data.find(r => r.id === prev.id);
          if (atualizada) return atualizada;
          // Primeira carga: seleciona a rodada ativa, ou proxima, ou a última
          return data.find(r => r.status === "ativa") || data.find(r => r.status === "proxima") || data[data.length - 1];
        });
        // O formato salvo no banco (na rodada aberta pra confirmações) é a
        // fonte de verdade — evita divergir do localStorage de outro admin/dispositivo
        const aberta = data.find(r => r.status === "ativa") || data.find(r => r.status === "proxima");
        if (aberta?.vagas_total) {
          const formato = FORMATOS_RODADA.find(f => f.total === aberta.vagas_total);
          if (formato) setFormatoRodadaPersistido(formato);
        }
      }
    }


    async function carregarJogadores() {
      const { data } = await supabase.from("jogadores").select("*").order("nome", { ascending: true });
      setJogadores(data || []);
    }

    // jogos.dupla_*_id — guarda o jogador_id junto do nome em cada posição
    // (ver migration 20260816120000_jogos_jogador_id.sql). Blinda as stats
    // por partida contra corrupção de nome (ex: substituição de jogador).
    function idPorNome(nome) {
      return jogadores.find(j => j.nome === nome)?.id || null;
    }

    async function salvarLocalRodada() {
      if (!rodadaSelecionada) return;
      setSalvandoLocal(true);
      const valor = localEdit.trim() || null;
      const { error } = await supabase.from("rodadas").update({ local: valor }).eq("id", rodadaSelecionada.id);
      if (error) mostrarMensagem("Erro ao salvar local: " + error.message, "erro");
      else mostrarMensagem("✅ Local da rodada atualizado.");
      await carregarRodadas();
      setSalvandoLocal(false);
    }

    async function marcarRodadaNaoRealizada() {
      if (!rodadaSelecionada) return;
      if (rodadaSelecionada.status === "finalizada") { mostrarMensagem("Essa rodada já foi finalizada.", "erro"); return; }
      const artigoRodadaSelecionada = rodadaSelecionada.tipo === "qualify" ? "o Qualify" : `a ${nomeRodada(rodadaSelecionada)}`;
      if (!confirm(`Confirma que ${artigoRodadaSelecionada} não vai acontecer? A data será adiada em 7 dias — confirmações e sorteio (se houver) são mantidos como estão.`)) return;
      setProcessandoRodada(true);
      const d = new Date(rodadaSelecionada.data + "T12:00:00");
      d.setDate(d.getDate() + 7);
      const novaData = d.toISOString().split("T")[0];
      const { error } = await supabase.from("rodadas").update({ data: novaData }).eq("id", rodadaSelecionada.id);
      if (error) mostrarMensagem("Erro ao adiar rodada: " + error.message, "erro");
      else mostrarMensagem(`✅ Rodada adiada para ${d.toLocaleDateString("pt-BR")}.`);
      await carregarRodadas();
      setProcessandoRodada(false);
    }

    async function cancelarSorteio() {
      if (!rodadaSelecionada) return;
      const { data: todosJogos } = await supabase.from("jogos").select("id, placar_a, placar_b").eq("rodada_id", rodadaSelecionada.id);
      if (!todosJogos || todosJogos.length === 0) { mostrarMensagem("Esta rodada ainda não tem sorteio para cancelar.", "erro"); return; }
      const comPlacar = todosJogos.some(j => j.placar_a !== null || j.placar_b !== null);
      if (comPlacar) { mostrarMensagem("Não é possível cancelar: já existem placares lançados nesta rodada.", "erro"); return; }
      const doRodadaSelecionada = rodadaSelecionada.tipo === "qualify" ? "do Qualify" : `da ${nomeRodada(rodadaSelecionada)}`;
      if (!confirm(`Confirma cancelar o sorteio ${doRodadaSelecionada}? Os ${todosJogos.length} jogos gerados serão apagados. As confirmações continuam valendo — é só gerar um novo sorteio.`)) return;
      setProcessandoRodada(true);
      const { data: deletados, error: erroDelete } = await supabase.from("jogos").delete().eq("rodada_id", rodadaSelecionada.id).select("id");
      if (erroDelete) { mostrarMensagem("Erro ao cancelar sorteio: " + erroDelete.message, "erro"); setProcessandoRodada(false); return; }
      if (!deletados || deletados.length === 0) { mostrarMensagem("Não foi possível apagar os jogos (sem permissão no banco). Nada foi alterado — avise o desenvolvedor.", "erro"); setProcessandoRodada(false); return; }
      await supabase.from("rodadas").update({ status: "proxima" }).eq("id", rodadaSelecionada.id);
      mostrarMensagem("✅ Sorteio cancelado. Gere um novo sorteio quando quiser.");
      await carregarRodadas();
      setProcessandoRodada(false);
    }

    async function salvarSlot(jogoId, campo, valor) {
      await supabase.from("jogos").update({ [campo]: valor || null, [campo + "_id"]: idPorNome(valor) }).eq("id", jogoId)
      await carregarJogos()
    }

    async function carregarJogos() {
      setLoading(true);
      setRankingPreview(null);
      let query = supabase.from("jogos").select("*").eq("rodada_id", rodadaSelecionada.id);
      // Rodada especial ou qualify: carrega todos os jogos (chave única, sem selecionar Ouro/Prata)
      if (rodadaSelecionada.tipo !== "especial" && rodadaSelecionada.tipo !== "qualify") {
        query = query.eq("chave", chaveAtiva);
      }
      const { data } = await query.order("rodada_interna").order("id", { ascending: true });
      setJogos(data || []);
      setLoading(false);
    }

    async function salvarJogo() {
      if (!novoJogo.dupla_a_1 || !novoJogo.dupla_a_2 || !novoJogo.dupla_b_1 || !novoJogo.dupla_b_2) {
        mostrarMensagem("Preencha os jogadores das duas duplas.", "erro"); return;
      }
      setSalvando(true);
      const payload = {
        rodada_id: rodadaSelecionada.id, numero_rodada: rodadaSelecionada.numero,
        dupla_a_1: novoJogo.dupla_a_1, dupla_a_2: novoJogo.dupla_a_2 || null,
        dupla_b_1: novoJogo.dupla_b_1, dupla_b_2: novoJogo.dupla_b_2 || null,
        dupla_a_1_id: idPorNome(novoJogo.dupla_a_1), dupla_a_2_id: idPorNome(novoJogo.dupla_a_2),
        dupla_b_1_id: idPorNome(novoJogo.dupla_b_1), dupla_b_2_id: idPorNome(novoJogo.dupla_b_2),
        placar_a: novoJogo.placar_a !== "" ? parseInt(novoJogo.placar_a) : null,
        placar_b: novoJogo.placar_b !== "" ? parseInt(novoJogo.placar_b) : null,
        chave: chaveAtiva,
      };
      let erro;
      if (editandoId) {
        ({ error: erro } = await supabase.from("jogos").update(payload).eq("id", editandoId));
      } else {
        ({ error: erro } = await supabase.from("jogos").insert(payload));
      }
      if (erro) mostrarMensagem("Erro: " + erro.message, "erro");
      else { mostrarMensagem(editandoId ? "Jogo atualizado!" : "Jogo salvo!"); resetForm(); carregarJogos(); }
      setSalvando(false);
    }

    async function excluirJogo(id) {
      if (!confirm("Excluir este jogo?")) return;
      const { error } = await supabase.from("jogos").delete().eq("id", id);
      if (error) mostrarMensagem("Erro ao excluir.", "erro");
      else { mostrarMensagem("Jogo excluído."); carregarJogos(); }
    }

    async function salvarPlacarInline(jogoId) {
      const p = placaresInline[jogoId];
      if (!p || p.a === "" || p.b === "") return;
      const pa = parseInt(p.a);
      const pb = parseInt(p.b);
      if (isNaN(pa) || isNaN(pb)) return;
      const tieA = placaresInline[jogoId]?.ta !== undefined && placaresInline[jogoId]?.ta !== "" ? parseInt(placaresInline[jogoId].ta) : undefined;
    const tieB = placaresInline[jogoId]?.tb !== undefined && placaresInline[jogoId]?.tb !== "" ? parseInt(placaresInline[jogoId].tb) : undefined;
    const updateData = { placar_a: pa, placar_b: pb };
    if (!isNaN(tieA) && !isNaN(tieB)) { updateData.tie_a = tieA; updateData.tie_b = tieB; }
    await supabase.from("jogos").update(updateData).eq("id", jogoId);
      await carregarJogos();
      setPlacaresInline(prev => { const n = {...prev}; delete n[jogoId]; return n; });
    }

    function resetForm() {
      setNovoJogo({ dupla_a_1: "", dupla_a_2: "", dupla_b_1: "", dupla_b_2: "", placar_a: "", placar_b: "" });
      setEditandoId(null);
    }

    function gerarSorteioLocal() {
      const jogadoresChave = jogadores.filter(j => j.chave === chaveAtiva).map(j => j.nome);
      if (jogadoresChave.length < 4) { mostrarMensagem("Poucos jogadores nesta chave.", "erro"); return; }
      const resultado = gerarSorteio(jogadoresChave);
      if (!resultado) { mostrarMensagem("Não foi possível gerar o sorteio.", "erro"); return; }
      setSorteioPreview(resultado);
    }

    async function salvarSorteio() {
      if (!sorteioPreview || !rodadaSelecionada) return;
      setSalvandoSorteio(true);
      await supabase.from("jogos").delete().eq("rodada_id", rodadaSelecionada.id).eq("chave", chaveAtiva).is("placar_a", null);
      const inserts = sorteioPreview.flatMap((rj) =>
        rj.map(([a1, a2, b1, b2]) => ({
          rodada_id: rodadaSelecionada.id, numero_rodada: rodadaSelecionada.numero,
          dupla_a_1: a1, dupla_a_2: a2, dupla_b_1: b1, dupla_b_2: b2,
          dupla_a_1_id: idPorNome(a1), dupla_a_2_id: idPorNome(a2),
          dupla_b_1_id: idPorNome(b1), dupla_b_2_id: idPorNome(b2),
          placar_a: null, placar_b: null, chave: chaveAtiva,
        }))
      );
      const { error } = await supabase.from("jogos").insert(inserts);
      if (error) mostrarMensagem("Erro ao salvar sorteio: " + error.message, "erro");
      else { mostrarMensagem("✅ Sorteio salvo!"); setSorteioPreview(null); carregarJogos(); }
      setSalvandoSorteio(false);
    }

    // ─── FECHAR LISTA ────────────────────────────────────────────────────────
    async function prepararFechamento() {
      const agora = new Date();
      const foraDoPrazo = agora.getDay() !== 5 || agora.getHours() < 14;

      const { data: proximasRodadas } = await supabase.from("rodadas").select("*").eq("status", "proxima").limit(1);
      const rodadaAlvo = proximasRodadas?.[0];
      if (!rodadaAlvo) { mostrarMensagem("Nenhuma rodada 'proxima' encontrada.", "erro"); return; }

      // Promove automaticamente da espera se houver vagas
      const { data: confirmadosAtuais } = await supabase.from("confirmacoes").select("id")
        .eq("rodada_id", rodadaAlvo.id).eq("status", "confirmado");
      const totalConfirmados = confirmadosAtuais?.length || 0;
      const totalEsperado = formatoRodada.total;
      const vagas = totalEsperado - totalConfirmados;
      if (vagas > 0) {
        const { data: listaEspera } = await supabase.from("confirmacoes").select("id")
          .eq("rodada_id", rodadaAlvo.id).eq("status", "espera")
          .order("created_at", { ascending: true }).limit(vagas);
        if (listaEspera && listaEspera.length > 0) {
          for (const c of listaEspera) {
            await supabase.from("confirmacoes").update({ status: "confirmado" }).eq("id", c.id);
          }
          mostrarMensagem(`✅ ${listaEspera.length} jogador(es) promovido(s) da lista de espera.`);
        }
      }

      const { data: confirmacoes } = await supabase
        .from("confirmacoes").select("*, jogadores(id, nome, chave)")
        .eq("rodada_id", rodadaAlvo.id).eq("status", "confirmado")
        .order("created_at", { ascending: true });

      if (!confirmacoes || confirmacoes.length < 8) { mostrarMensagem("Confirmados insuficientes (mínimo 8).", "erro"); return; }

      // Busca ranking da última rodada finalizada DA MESMA LIGA para calcular subida/descida
      // (sem esse filtro, a 1a rodada de uma liga nova herdaria a Ouro/Prata da liga anterior)
      const { data: rodadasFinalizadas } = await supabase.from("rodadas").select("*")
        .eq("status", "finalizada").eq("liga", rodadaAlvo.liga).order("numero", { ascending: false });
      // Especial não separa por Ouro/Prata (times fixos, ver draft) — não serve de
      // referência pra subida/descida. Qualify serve sim: essa é a Rodada 1 tratando o
      // Qualify como se fosse uma rodada normal de verdade — quem da Ouro não confirma dá
      // lugar ao próximo melhor colocado da Prata NO PRÓPRIO QUALIFY (ver rankAnt abaixo,
      // que recalcula essa classificação porque o Qualify não grava ranking_rodada). Sem
      // fallback pra rodadasFinalizadas[0] quando nada foi achado: cai no branch "primeira
      // rodada" (usa chave do banco, que o Qualify já deixou correta).
      const rodAntRef = rodadasFinalizadas?.find(r => r.tipo !== "especial");

      const nomeConfirmados = new Set(confirmacoes.map(c => c.jogadores?.nome));
      // Formato 24/28 -> Ouro sempre com 12; formato 32 -> Ouro expande para 16.
      const ouroAlvo = formatoRodada.ouro || 12;
      const prataAlvo = formatoRodada.prata || 12;
      let jogadoresOuro;
      let jogadoresPrata = [];

      if (!rodAntRef) {
        // Primeira rodada: usa chave do banco
        jogadoresOuro = confirmacoes.filter(c => c.jogadores?.chave === "ouro").map(c => c.jogadores?.nome);
        jogadoresPrata = confirmacoes.filter(c => c.jogadores?.chave === "prata").map(c => c.jogadores?.nome);
      } else {
        let rankAnt;
        if (rodAntRef.tipo === "qualify") {
          // Qualify não grava ranking_rodada (não vale ponto de liga) — recalcula a
          // classificação final a partir dos jogos, com os mesmos critérios de
          // pontos/desempate de uma rodada normal (ver calcularRankingQualify).
          const { data: jogosQualify } = await supabase.from("jogos").select("*").eq("rodada_id", rodAntRef.id);
          const rankingQualify = calcularRankingQualify(jogosQualify || []);
          const ouroAlvoQualify = alvoOuroPorTotal(rankingQualify.length);
          rankAnt = rankingQualify.map((j, idx) => ({
            posicao: idx + 1,
            chave: idx < ouroAlvoQualify ? "ouro" : "prata",
            jogadores: { nome: j.nome },
          }));
        } else {
          const { data } = await supabase.from("ranking_rodada")
            .select("*, jogadores(id, nome)")
            .eq("rodada_id", rodAntRef.id)
            .order("posicao", { ascending: true });
          rankAnt = data || [];
        }

        const rankOuro = rankAnt.filter(r => r.chave === "ouro");
        const rankPrata = rankAnt.filter(r => r.chave === "prata");

        // Os 3 últimos da Ouro descem
        // Ouro de 12+ : descem os 3 últimos (e sobem 3 da Prata). Ouro menor (formato
        // 16 = 8 na Ouro): mantém os (alvo - 3) melhores e descem todos os demais,
        // pra a troca continuar sendo de 3 (3 sobem da Prata).
        const qtdDescem = ouroAlvo < 12 ? Math.max(3, rankOuro.length - (ouroAlvo - 3)) : 3;
        const ultimosOuro = rankOuro.slice(-qtdDescem);
        const ouroDescem = new Set(ultimosOuro.map(r => r.jogadores?.nome));

        // Ouro que fica (posições 1-9 que confirmaram)
        const ouroFicam = rankOuro
          .filter(r => !ouroDescem.has(r.jogadores?.nome) && nomeConfirmados.has(r.jogadores?.nome))
          .map(r => r.jogadores?.nome);
        // Prata confirmada ordenada por posicao
        const prataTodos = rankPrata
          .filter(r => nomeConfirmados.has(r.jogadores?.nome))
          .sort((a, b) => a.posicao - b.posicao);
        // Top 3 da Prata que confirmaram (sempre sobem)
        const prataSobemFixos = prataTodos.filter(r => r.posicao <= 3).map(r => r.jogadores?.nome);
        // Vagas não preenchidas pelos top 3 (ex: 1º não confirmou)
        const vagasFixasNaoPreenchidas = 3 - prataSobemFixos.length;
        // Faltas na Ouro (pos 1-9)
        const ouroEfetivos = rankOuro.filter(r => !ouroDescem.has(r.jogadores?.nome));
        const qtdFaltasEfetivas = ouroEfetivos.filter(r => !nomeConfirmados.has(r.jogadores?.nome)).length;
        // Formato expandido (32 atletas): Ouro precisa de mais gente além do padrão de 12,
        // então essas vagas extras entram no mesmo fluxo de subida (4-6, depois mantém 10-12, depois 7+)
        const expansaoFormato = Math.max(0, ouroAlvo - 12);
        // Sobe pos 4, 5, 6 da Prata por falta na Ouro (ou por expansão de formato)
        const totalVagasExtras = qtdFaltasEfetivas + vagasFixasNaoPreenchidas + expansaoFormato;
        const prataSobemExtras = prataTodos.filter(r => r.posicao >= 4 && r.posicao <= 6)
          .slice(0, totalVagasExtras).map(r => r.jogadores?.nome);
        const vagasRestantes = totalVagasExtras - prataSobemExtras.length;
        // Quem "mantém" são os próprios candidatos a descer (ultimosOuro),
        // na ordem de melhor colocado primeiro — não posições fixas 10/11/12,
        // que só correspondem à Ouro de 12 jogadores. Numa Ouro de 16 (formato
        // 32), ouroFicam já vai até a posição 13, e usar [10,11,12] fixo
        // duplicava esses nomes (já estavam em ouroFicam) em vez de resgatar
        // quem realmente ia descer.
        const ouroMantem = [];
        if (vagasRestantes > 0) {
          let vagasPreenchidas = 0;
          for (const jogPos of ultimosOuro) {
            if (vagasPreenchidas >= vagasRestantes) break;
            if (nomeConfirmados.has(jogPos.jogadores?.nome)) {
              ouroMantem.push(jogPos.jogadores?.nome);
              vagasPreenchidas++;
            }
          }
        }
        // Se ainda faltar → sobe pos 7, 8, 9... da Prata
        const vagasAindaRestantes = vagasRestantes - ouroMantem.length;
        const prataSobemUltimos = vagasAindaRestantes > 0
          ? prataTodos.filter(r => r.posicao >= 7).slice(0, vagasAindaRestantes).map(r => r.jogadores?.nome)
          : [];
        // EXCEÇÃO SÓ DA RODADA 11 (decisão do grupo): a Rodada 10 teve só a Ouro,
        // sem Prata. Se ainda sobrou vaga e não há ninguém na Prata de referência
        // pra subir, sobem os melhores colocados da Ouro da rodada normal
        // finalizada anterior (R9), do 1º em diante, entre quem confirmou e ainda
        // não está na Ouro. Nas demais rodadas vale a regra normal acima.
        const vagasFallback = vagasAindaRestantes - prataSobemUltimos.length;
        let fallbackSobem = [];
        if (vagasFallback > 0 && rodadaAlvo.numero === 11) {
          const rodFallback = rodadasFinalizadas.find(r => r.tipo === "normal" && r.numero < rodAntRef.numero);
          if (rodFallback) {
            const { data: rankFallback } = await supabase.from("ranking_rodada")
              .select("posicao, jogadores(id, nome)")
              .eq("rodada_id", rodFallback.id).eq("chave", "ouro")
              .order("posicao", { ascending: true });
            const jaNaOuro = new Set([...ouroFicam, ...ouroMantem, ...prataSobemFixos, ...prataSobemExtras, ...prataSobemUltimos]);
            fallbackSobem = (rankFallback || [])
              .map(r => r.jogadores?.nome)
              .filter(nome => nome && nomeConfirmados.has(nome) && !jaNaOuro.has(nome))
              .slice(0, vagasFallback);
          }
        }
        const prataSobem = [...prataSobemFixos, ...prataSobemExtras, ...prataSobemUltimos, ...fallbackSobem];
        jogadoresOuro = [...ouroFicam, ...ouroMantem, ...prataSobem];
        const nomesOuro = new Set(jogadoresOuro);

        // Prata: todos os confirmados que não foram para Ouro
        const nomesUsados = new Set(nomesOuro);
        jogadoresPrata = [];
        prataTodos.slice(prataSobem.length).forEach(r => {
          if (!nomesUsados.has(r.jogadores?.nome)) { jogadoresPrata.push(r.jogadores?.nome); nomesUsados.add(r.jogadores?.nome); }
        });
        // Quem desceu da Ouro e confirmou
        ouroDescem.forEach(nome => {
          if (nomeConfirmados.has(nome) && !nomesUsados.has(nome)) { jogadoresPrata.push(nome); nomesUsados.add(nome); }
        });
        // Confirmados que não aparecem no ranking (estreantes)
        confirmacoes.forEach(c => {
          const nome = c.jogadores?.nome;
          if (nome && !nomesUsados.has(nome)) { jogadoresPrata.push(nome); nomesUsados.add(nome); }
        });

        // Atualiza a chave dos jogadores no banco de acordo com a prévia
        for (const nome of jogadoresOuro) {
          const jog = confirmacoes.find(c => c.jogadores?.nome === nome)?.jogadores;
          if (jog && jog.chave !== "ouro") await supabase.from("jogadores").update({ chave: "ouro" }).eq("id", jog.id);
        }
        for (const nome of jogadoresPrata) {
          const jog = confirmacoes.find(c => c.jogadores?.nome === nome)?.jogadores;
          if (jog && jog.chave !== "prata") await supabase.from("jogadores").update({ chave: "prata" }).eq("id", jog.id);
        }
      }

      if (jogadoresOuro.length < 4) { mostrarMensagem(`Ouro com ${jogadoresOuro.length} confirmados. Mínimo 4.`, "erro"); return; }
      if (jogadoresPrata.length < 4) { mostrarMensagem(`Prata com ${jogadoresPrata.length} confirmados. Mínimo 4.`, "erro"); return; }

      // Confere se bateu exatamente no alvo do formato selecionado (12/12, 12/16 ou 16/16).
      // O sorteio só sabe montar chaves com exatamente 12 ou 16 jogadores — se não bateu,
      // é melhor avisar aqui do que travar mais adiante com "Erro ao gerar sorteio".
      if (rodAntRef && (jogadoresOuro.length !== ouroAlvo || jogadoresPrata.length !== prataAlvo)) {
        mostrarMensagem(
          `Formato ${formatoRodada.label} atletas esperava ${ouroAlvo} na Ouro e ${prataAlvo} na Prata, mas ficou ${jogadoresOuro.length}/${jogadoresPrata.length}. Ajuste as confirmações ou promova/substitua manualmente antes de fechar.`,
          "erro"
        );
        return;
      }

      setPreviewFechamento({ rodada: rodadaAlvo, ouro: jogadoresOuro, prata: jogadoresPrata, total: confirmacoes.length, foraDoPrazo });
    }

    async function confirmarFechamento() {
      if (!previewFechamento) return;
      setFechandoLista(true);
      const { rodada, ouro: jogOuro, prata: jogPrata } = previewFechamento;
      const erros = [];

      for (const nome of jogOuro) {
        const jog = jogadores.find(j => j.nome === nome);
        if (!jog) continue;
        const { error } = await supabase.from("jogadores").update({ chave: "ouro" }).eq("id", jog.id);
        if (error) erros.push(`chave ${nome}: ${error.message}`);
      }
      for (const nome of jogPrata) {
        const jog = jogadores.find(j => j.nome === nome);
        if (!jog) continue;
        const { error } = await supabase.from("jogadores").update({ chave: "prata" }).eq("id", jog.id);
        if (error) erros.push(`chave ${nome}: ${error.message}`);
      }
      if (erros.length > 0) { mostrarMensagem("Erros: " + erros.join(", "), "erro"); setFechandoLista(false); return; }

      const sorteioOuro = gerarSorteio(jogOuro);
      const sorteioPrata = gerarSorteio(jogPrata);
      if (!sorteioOuro || !sorteioPrata) { mostrarMensagem("Erro ao gerar sorteio.", "erro"); setFechandoLista(false); return; }

      const insertsOuro = sorteioOuro.flatMap((rj, ri) => rj.map(([a1, a2, b1, b2]) => ({ rodada_id: rodada.id, numero_rodada: rodada.numero, dupla_a_1: a1, dupla_a_2: a2, dupla_b_1: b1, dupla_b_2: b2, dupla_a_1_id: idPorNome(a1), dupla_a_2_id: idPorNome(a2), dupla_b_1_id: idPorNome(b1), dupla_b_2_id: idPorNome(b2), placar_a: null, placar_b: null, chave: "ouro", rodada_interna: ri + 1 })));
      const insertsPrata = sorteioPrata.flatMap((rj, ri) => rj.map(([a1, a2, b1, b2]) => ({ rodada_id: rodada.id, numero_rodada: rodada.numero, dupla_a_1: a1, dupla_a_2: a2, dupla_b_1: b1, dupla_b_2: b2, dupla_a_1_id: idPorNome(a1), dupla_a_2_id: idPorNome(a2), dupla_b_1_id: idPorNome(b1), dupla_b_2_id: idPorNome(b2), placar_a: null, placar_b: null, chave: "prata", rodada_interna: ri + 1 })));

      await supabase.from("jogos").delete().eq("rodada_id", rodada.id).is("placar_a", null);
      const { error: erroInsert } = await supabase.from("jogos").insert([...insertsOuro, ...insertsPrata]);
      if (erroInsert) { mostrarMensagem("Erro ao salvar jogos: " + erroInsert.message, "erro"); setFechandoLista(false); return; }

      await supabase.from("rodadas").update({ status: "ativa" }).eq("id", rodada.id);
      await carregarJogadores();
      await carregarRodadas();
      setPreviewFechamento(null);
      setFechandoLista(false);
      await enviarNotificacao("Sorteio publicado!", `O sorteio da Rodada ${rodada.numero} foi publicado. Confira seus jogos!`, "/rodada");
      mostrarMensagem(`Lista fechada! Sorteio publicado para a Rodada ${rodada.numero}.`);
    }
  async function enviarLembrete(titulo, corpo) {
    await enviarNotificacao(titulo, corpo, "/confirmacao");
    mostrarMensagem("Lembrete enviado para todos!");
  }

  async function enviarNotificacao(titulo, corpo, url, jogadorIds) {
      try {
        await enviarPush({ jogadorIds, title: titulo, body: corpo, url });
      } catch (e) { console.error("Erro notificacao:", e); }
    }
    // ─── PONTUAÇÃO ───────────────────────────────────────────────────────────
    function calcularRankingLocal(jogosChave, chave) {
      const ehEspecial = rodadaSelecionada?.tipo === "especial";
      const stats = {};
      const confrontos = {};
      const addJogador = (nome) => { if (nome && !stats[nome]) { stats[nome] = { nome, pts: 0, vitorias: 0, saldo: 0, saldoTie: 0 }; confrontos[nome] = {}; } };

      for (const jogo of jogosChave) {
        if (jogo.placar_a === null || jogo.placar_b === null) continue;
        const { dupla_a_1, dupla_a_2, dupla_b_1, dupla_b_2, placar_a, placar_b, tie_a, tie_b } = jogo;
        [dupla_a_1, dupla_a_2, dupla_b_1, dupla_b_2].forEach(addJogador);
        const jogadoresA = [dupla_a_1, dupla_a_2].filter(Boolean);
        const jogadoresB = [dupla_b_1, dupla_b_2].filter(Boolean);
        const venceuA = placar_a > placar_b;
        const saldo = Math.abs(placar_a - placar_b);
        const vencedores = venceuA ? jogadoresA : jogadoresB;
        const perdedores = venceuA ? jogadoresB : jogadoresA;

        if (ehEspecial) {
          // Rodada especial: pontuação por saldo de games
          // Vencedor ganha o saldo (6x0=6, 6x1=5, etc), perdedor ganha 0
          vencedores.forEach(n => { stats[n].pts += saldo; stats[n].vitorias += 1; stats[n].saldo += saldo; });
          perdedores.forEach(n => { stats[n].saldo -= saldo; });
        } else {
          // Rodada normal: vencedor 15+saldo, perdedor games conquistados
          vencedores.forEach(n => { stats[n].pts += 15 + saldo; stats[n].vitorias += 1; stats[n].saldo += saldo; });
          perdedores.forEach(n => { stats[n].pts += venceuA ? placar_b : placar_a; stats[n].saldo -= saldo; });
        }
        // Placar do tiebreak (só existe quando o jogo foi decidido por um) —
        // usado só como último desempate (ver comparador abaixo), não entra
        // em pts/saldo.
        if (tie_a != null && tie_b != null) {
          const saldoTieJogo = tie_a - tie_b;
          jogadoresA.forEach(n => { stats[n].saldoTie += saldoTieJogo; });
          jogadoresB.forEach(n => { stats[n].saldoTie -= saldoTieJogo; });
        }
        jogadoresA.forEach(a => { jogadoresB.forEach(b => { if (venceuA) { confrontos[a][b] = (confrontos[a][b] || 0) + 1; } else { confrontos[b][a] = (confrontos[b][a] || 0) + 1; } }); });
      }

      const jogadoresList = Object.values(stats);
      // Desempate: pontos -> saldo de games -> confronto direto -> saldo do
      // placar de tiebreak (último critério, só decide se nada acima resolveu).
      jogadoresList.sort((a, b) => {
        if (b.pts !== a.pts) return b.pts - a.pts;
        if (b.saldo !== a.saldo) return b.saldo - a.saldo;
        const confrontoDiff = (confrontos[b.nome]?.[a.nome] || 0) - (confrontos[a.nome]?.[b.nome] || 0);
        if (confrontoDiff !== 0) return confrontoDiff;
        return (b.saldoTie || 0) - (a.saldoTie || 0);
      });

      if (ehEspecial) {
        // Rodada especial: times definidos pelo campo chave do jogo
        // Usa timesEspecial (do estado) para saber o time de cada jogador
        // Calcula total de pontos do dia por time para determinar vencedor
        const ptsPorTime = { time_a: 0, time_b: 0 };

        jogadoresList.forEach(j => {
          const meuTime = timesEspecial.time_a.includes(j.nome) ? "time_a"
                        : timesEspecial.time_b.includes(j.nome) ? "time_b"
                        : "time_a"; // fallback
          ptsPorTime[meuTime] += j.pts;
          j.time = meuTime;
        });

        const timeVencedor = ptsPorTime.time_a >= ptsPorTime.time_b ? "time_a" : "time_b";

        jogadoresList.forEach((j, idx) => {
          const isVencedor = j.time === timeVencedor;
          j.ptosLiga = (isVencedor ? 40 : 10) + j.vitorias * 3;
          j.posicao = idx + 1;
          j.timeVencedor = isVencedor;
        });
      } else {
        const especial = RODADAS_ESPECIAIS.includes(rodadaSelecionada?.numero);
        const dobra = especial ? 2 : 1;
        jogadoresList.forEach((j, idx) => {
          // Especial: Ouro e Prata pontuam igualmente pela tabela de posição
          // (sem o piso fixo de 8 nem o bônus de campeão da Prata), com tudo
          // dobrado — inclusive o bônus de vitória (3 -> 6).
          const posPts = especial ? (PONTOS_OURO[idx] || 8) : (chave === "ouro" ? (PONTOS_OURO[idx] || 8) : 8);
          const bonusCampeaoPrata = (!especial && chave === "prata" && idx === 0) ? 3 : 0;
          j.ptosLiga = (posPts + j.vitorias * 3 + bonusCampeaoPrata) * dobra;
          j.posicao = idx + 1;
        });
      }
      return jogadoresList;
    }

    async function calcularPontuacao() {
      if (!rodadaSelecionada) return;
      setCalculando(true);
      const { data: todosJogos, error } = await supabase.from("jogos").select("*").eq("rodada_id", rodadaSelecionada.id);
      if (error) { mostrarMensagem("Erro ao buscar jogos.", "erro"); setCalculando(false); return; }
      if (rodadaSelecionada?.tipo === "especial") {
        // Especial: todos os jogos juntos (time_a e time_b), sem separação ouro/prata
        const todosJogosEspecial = todosJogos.filter(j => j.chave === "especial" || j.chave === "time_a" || j.chave === "time_b");
        // Todo jogador com placar lançado precisa estar em timesEspecial —
        // calcularRankingLocal cairia no fallback "time_a" pra quem não
        // está, o que pode inverter o time vencedor silenciosamente.
        const nomesComPlacar = new Set(todosJogosEspecial.filter(j => j.placar_a !== null && j.placar_b !== null)
          .flatMap(j => [j.dupla_a_1, j.dupla_a_2, j.dupla_b_1, j.dupla_b_2].filter(Boolean)));
        const nomesSemTime = [...nomesComPlacar].filter(n => !timesEspecial.time_a.includes(n) && !timesEspecial.time_b.includes(n));
        if (nomesSemTime.length > 0) {
          mostrarMensagem(`Atribua um time (A ou B) pra: ${nomesSemTime.join(", ")} antes de calcular.`, "erro");
          setCalculando(false);
          return;
        }
        const rankEspecial = calcularRankingLocal(todosJogosEspecial, "especial");
        setRankingPreview({ ouro: rankEspecial, prata: [] });
      } else {
        setRankingPreview({
          ouro: calcularRankingLocal(todosJogos.filter(j => j.chave === "ouro"), "ouro"),
          prata: calcularRankingLocal(todosJogos.filter(j => j.chave === "prata"), "prata"),
        });
      }
      setCalculando(false);
    }

  async function calcularBadges(rodadaId, ranking) {
    if (!ranking) return;
    const { data: jogsDB } = await supabase.from("jogadores").select("id, nome, chave");
    if (!jogsDB) return;
    const { data: jogosRodada } = await supabase.from("jogos").select("*").eq("rodada_id", rodadaId);
    const findJog = (nome) => jogsDB.find(j => j.nome === nome);
    const badges = [];
    const todosRanking = [...(ranking.ouro || []), ...(ranking.prata || [])];
    // Rodada especial: todo mundo (times A e B) entra em ranking.ouro como
    // artifício técnico, sem chave real — badges de chave (campeão da chave,
    // último da chave, subiu/desceu de chave) não fazem sentido aqui, porque
    // ninguém realmente muda de chave numa rodada especial (só a normal, ver
    // salvarPontuacao).
    const ehEspecial = rodadaSelecionada?.tipo === "especial";
    if (!ehEspecial) {
      const campeaoOuro = ranking.ouro?.[0];
      if (campeaoOuro) { const jog = findJog(campeaoOuro.nome); if (jog) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "campeao_ouro" }); }
      const campeaoPrata = ranking.prata?.[0];
      if (campeaoPrata) { const jog = findJog(campeaoPrata.nome); if (jog) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "campeao_prata" }); }
      const ultimoOuro = ranking.ouro?.[(ranking.ouro?.length || 0) - 1];
      if (ultimoOuro) { const jog = findJog(ultimoOuro.nome); if (jog) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "congelado" }); }
      const ultimoPrata = ranking.prata?.[(ranking.prata?.length || 0) - 1];
      if (ultimoPrata) { const jog = findJog(ultimoPrata.nome); if (jog) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "congelado" }); }
      for (const j of (ranking.ouro || []).slice(-3)) { const jog = findJog(j.nome); if (jog) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "queda_livre" }); }
      for (const j of (ranking.prata || []).slice(0, 3)) { const jog = findJog(j.nome); if (jog) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "ascensao" }); }
    }
    for (const j of todosRanking) {
      const jog = findJog(j.nome); if (!jog) continue;
      if (j.vitorias >= 4) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "dia_perfeito" });
      else if (j.vitorias >= 3) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "hat_trick" });
      if (j.vitorias === 0) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "dia_negro" });
    }
    if (jogosRodada) {
      const statsJog = {};
      for (const jogo of jogosRodada) {
        if (jogo.placar_a === null || jogo.placar_b === null) continue;
        const lados = [
          { nome: jogo.dupla_a_1, meu: jogo.placar_a, adv: jogo.placar_b },
          { nome: jogo.dupla_a_2, meu: jogo.placar_a, adv: jogo.placar_b },
          { nome: jogo.dupla_b_1, meu: jogo.placar_b, adv: jogo.placar_a },
          { nome: jogo.dupla_b_2, meu: jogo.placar_b, adv: jogo.placar_a },
        ].filter(x => x.nome);
        for (const { nome, meu, adv } of lados) {
          if (!statsJog[nome]) statsJog[nome] = { saldo: 0, tomouPneu: false, vitoriasRelamp: 0, derrotas: 0, todosDiff3: true, total: 0 };
          const venceu = meu > adv;
          statsJog[nome].saldo += (meu - adv);
          statsJog[nome].total++;
          if (venceu) { if (adv <= 1) statsJog[nome].vitoriasRelamp++; }
          else {
            statsJog[nome].derrotas++;
            if (meu === 0) statsJog[nome].tomouPneu = true;
            if (adv - meu < 3) statsJog[nome].todosDiff3 = false;
          }
        }
      }
      const maxSaldo = Math.max(...Object.values(statsJog).map(s => s.saldo));
      for (const [nome, s] of Object.entries(statsJog)) {
        const jog = findJog(nome); if (!jog) continue;
        if (s.saldo === maxSaldo && maxSaldo > 0) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "artilheiro" });
        if (s.tomouPneu) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "pneu" });
        if (s.derrotas === s.total && s.total > 0 && s.todosDiff3) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "dormindo" });
        const rankJ = todosRanking.find(r => r.nome === nome);
        if (rankJ && rankJ.vitorias === s.total && s.vitoriasRelamp === s.total && s.total > 0) badges.push({ jogador_id: jog.id, rodada_id: rodadaId, tipo: "relampago" });
      }
    }
    if (badges.length > 0) {
      const { error } = await supabase.from("badges").upsert(badges, { onConflict: "jogador_id,rodada_id,tipo", ignoreDuplicates: true });
      if (error) {
        console.error("Erro ao gravar badges:", error);
        mostrarMensagem("Pontuação salva, mas houve erro ao gravar os badges da rodada: " + error.message, "erro");
      }
    }
  }

    // Posta um resumo da rodada no Feed, atribuído ao próprio admin logado
    // (a RLS de feed_posts só deixa postar em nome do jogador vinculado à
    // conta autenticada — não existe "post do sistema").
    async function postarResumoFeed(rodada, ranking) {
      if (!ranking) return;
      try {
        const { data: meuJog } = await supabase.from("jogadores").select("id").eq("user_id", session.user.id).limit(1);
        const meuJogadorId = meuJog?.[0]?.id;
        if (!meuJogadorId) return;

        let texto;
        if (rodada.tipo === "especial") {
          const vencedor = (ranking.ouro || []).find(j => j.timeVencedor);
          texto = vencedor
            ? `🏆 Rodada Especial ${rodada.numero} encerrada! Time ${vencedor.time === "time_a" ? "A" : "B"} levou a melhor no saldo de games.`
            : `🎾 Rodada Especial ${rodada.numero} encerrada!`;
        } else {
          const campeaoOuro = ranking.ouro?.[0]?.nome;
          const campeaoPrata = ranking.prata?.[0]?.nome;
          const partes = [];
          if (campeaoOuro) partes.push(`🥇 Ouro: ${campeaoOuro}`);
          if (campeaoPrata) partes.push(`🥈 Prata: ${campeaoPrata}`);
          texto = partes.length > 0
            ? `🎾 Rodada ${rodada.numero} encerrada!\n${partes.join(" · ")}`
            : `🎾 Rodada ${rodada.numero} encerrada!`;
        }

        await supabase.from("feed_posts").insert({ jogador_id: meuJogadorId, texto });
      } catch (e) { console.error("Erro ao postar resumo no feed:", e); }
    }

    async function salvarPontuacao() {
      if (!rankingPreview) return;
      setCalculando(true);
      const todos = [...rankingPreview.ouro, ...rankingPreview.prata];
      const erros = [];

      for (const j of todos) {
        const jogador = jogadores.find(jg => jg.nome === j.nome);
        if (!jogador) { erros.push(`Não encontrado: ${j.nome}`); continue; }
        const { data: existentes } = await supabase.from("pontuacao").select("id").eq("jogador_id", jogador.id).eq("rodada_id", rodadaSelecionada.id);
        const existente = existentes?.[0];
        const { error } = existente
          ? await supabase.from("pontuacao").update({ pontos: j.ptosLiga, vitorias: j.vitorias }).eq("id", existente.id)
          : await supabase.from("pontuacao").insert({ jogador_id: jogador.id, rodada_id: rodadaSelecionada.id, pontos: j.ptosLiga, vitorias: j.vitorias });
        if (error) erros.push(`Pontuação de ${j.nome}: ${error.message}`);
      }

      // Aborta ANTES de mexer em chave/ranking/status da rodada — se a
      // pontuação de alguém não gravou, o resto (subida/descida, ranking,
      // "rodada finalizada") ficaria baseado em dado incompleto.
      if (erros.length > 0) { mostrarMensagem("Erros ao salvar pontuação — nada mais foi gravado: " + erros.join(", "), "erro"); setCalculando(false); return; }

      // Todo jogador ativo que não jogou esta rodada (confirmado ou não) grava
      // pontos:0 explicitamente — falta é de quem não foi, não só de quem
      // confirmou e não apareceu. Sem isso, a rodada simplesmente não existe
      // pra ele e não pode ser descartada como manda o regulamento
      // ("faltas contam pontuação 0").
      const nomesQuePontuaram = new Set(todos.map(j => j.nome));
      const faltantes = jogadores.filter(jog => jog.ativo && !nomesQuePontuaram.has(jog.nome));
      for (const jog of faltantes) {
        const { data: existentes } = await supabase.from("pontuacao").select("id")
          .eq("jogador_id", jog.id).eq("rodada_id", rodadaSelecionada.id);
        if (!existentes || existentes.length === 0) {
          const { error } = await supabase.from("pontuacao").insert({ jogador_id: jog.id, rodada_id: rodadaSelecionada.id, pontos: 0, vitorias: 0 });
          if (error) erros.push(`Pontos 0 de ${jog.nome}: ${error.message}`);
        }
      }

      if (rodadaSelecionada?.tipo === "especial") {
        // Especial: salva com chave = time do jogador
        for (const j of (rankingPreview.ouro || [])) {
          const jogador = jogadores.find(jg => jg.nome === j.nome);
          if (!jogador) continue;
          await supabase.from("ranking_rodada").delete().eq("rodada_id", rodadaSelecionada.id).eq("jogador_id", jogador.id);
          const { error } = await supabase.from("ranking_rodada").insert({ rodada_id: rodadaSelecionada.id, jogador_id: jogador.id, chave: j.time || "time_a", posicao: j.posicao, pontos_liga: j.ptosLiga });
          if (error) erros.push(`Ranking de ${j.nome}: ${error.message}`);
        }
      } else {
        for (const chave of ["ouro", "prata"]) {
          for (const j of (rankingPreview[chave] || [])) {
            const jogador = jogadores.find(jg => jg.nome === j.nome);
            if (!jogador) continue;
            await supabase.from("ranking_rodada").delete().eq("rodada_id", rodadaSelecionada.id).eq("jogador_id", jogador.id);
            const { error } = await supabase.from("ranking_rodada").insert({ rodada_id: rodadaSelecionada.id, jogador_id: jogador.id, chave, posicao: j.posicao, pontos_liga: j.ptosLiga });
            if (error) erros.push(`Ranking de ${j.nome}: ${error.message}`);
          }
        }
      }

      if (rodadaSelecionada?.tipo !== "especial") {
        // 1. Os 3 últimos da Ouro descem
        for (const nome of (rankingPreview.ouro || []).slice(-3).map(j => j.nome)) {
          const jog = jogadores.find(jg => jg.nome === nome);
          if (jog) { const { error } = await supabase.from("jogadores").update({ chave: "prata" }).eq("id", jog.id); if (error) erros.push(`Descida de ${nome}: ${error.message}`); }
        }
        // 2. Os 3 primeiros da Prata sobem
        for (const nome of (rankingPreview.prata || []).slice(0, 3).map(j => j.nome)) {
          const jog = jogadores.find(jg => jg.nome === nome);
          if (jog) { const { error } = await supabase.from("jogadores").update({ chave: "ouro" }).eq("id", jog.id); if (error) erros.push(`Subida de ${nome}: ${error.message}`); }
        }
        // 3. Jogadores da Ouro que NÃO jogaram esta rodada → descem para Prata
        const nomesQueJogaram = new Set([
          ...(rankingPreview.ouro || []).map(j => j.nome),
          ...(rankingPreview.prata || []).map(j => j.nome),
        ]);
        const jogadoresOuroQueFaltaram = jogadores.filter(
          jg => jg.chave === "ouro" && !nomesQueJogaram.has(jg.nome)
        );
        for (const jog of jogadoresOuroQueFaltaram) {
          const { error } = await supabase.from("jogadores").update({ chave: "prata" }).eq("id", jog.id);
          if (error) erros.push(`Rebaixamento de ${jog.nome}: ${error.message}`);
        }
        if (jogadoresOuroQueFaltaram.length > 0) {
          console.log("Rebaixados por falta:", jogadoresOuroQueFaltaram.map(j => j.nome));
        }
      }

      if (erros.length > 0) {
        mostrarMensagem("Pontuação salva, mas houve erros no ranking/chaves — confira manualmente: " + erros.join(", "), "erro");
        setCalculando(false);
        return;
      }

      const { error: erroFinaliza } = await supabase.from("rodadas").update({ status: "finalizada" }).eq("id", rodadaSelecionada.id);
      if (erroFinaliza) {
        mostrarMensagem("Pontuação e ranking salvos, mas não consegui marcar a rodada como finalizada: " + erroFinaliza.message, "erro");
        setCalculando(false);
        return;
      }

      const { data: proximaExistente } = await supabase.from("rodadas").select("id").eq("status", "proxima").limit(1);
      if (!proximaExistente || proximaExistente.length === 0) {
        const proximoNumero = rodadaSelecionada.numero + 1;
        // tipo sempre "normal" — as rodadas especiais (4/8/12) agora usam o
        // formato normal, só com pontuação diferente (ver RODADAS_ESPECIAIS
        // em calcularRankingLocal). tipo:"especial" (draft de times) fica
        // disponível pra uma liga futura, mas não é mais atribuído aqui.
        await supabase.from("rodadas").insert({ numero: proximoNumero, data: proximoSabadoISO(), status: "proxima", liga: rodadaSelecionada.liga, tipo: "normal" });
        await enviarNotificacao("Lista aberta!", `A lista para a Rodada ${proximoNumero} esta aberta. Confirme sua presenca!`, "/confirmacao");
        mostrarMensagem(`✅ Pontuação salva! Rodada ${proximoNumero} criada.`);
      } else {
        await enviarNotificacao("Resultado da Rodada " + rodadaSelecionada.numero + "!", "A pontuacao foi calculada. Confira a classificacao!", "/classificacao");
      mostrarMensagem("✅ Pontuação salva e chaves atualizadas!");
      }

      // Calcula badges da rodada
      await calcularBadges(rodadaSelecionada.id, rankingPreview);

      // Posta um resumo automático no Feed, pra ele ficar vivo toda semana
      // sem depender de alguém lembrar de postar manualmente.
      await postarResumoFeed(rodadaSelecionada, rankingPreview);

      await carregarJogadores();
      setRankingPreview(null);
      carregarRodadas();
      setCalculando(false);
    }

    // ─── CONVITES ────────────────────────────────────────────────────────────
    async function carregarConvites() {
      setLoadingConvites(true);
      const { data } = await supabase.from("convites").select("*").order("created_at", { ascending: false }).limit(20);
      setConvites(data || []);
      setLoadingConvites(false);
    }

    async function substituirJogador() {
      if (!substAusente || !substReserva || !rodadaSelecionada) return;
      setSubstProcessando(true);
      const jogadorAusente = jogadores.find(j => j.nome === substAusente);
      if (!jogadorAusente) { mostrarMensagem("Jogador ausente não encontrado.", "erro"); setSubstProcessando(false); return; }
      const { data: jogosRodada } = await supabase.from("jogos").select("*").eq("rodada_id", rodadaSelecionada.id);
      if (!jogosRodada) { mostrarMensagem("Erro ao buscar jogos.", "erro"); setSubstProcessando(false); return; }

      // `rodadas` não tem updated_at — usa o created_at mais antigo dos jogos
      // dessa rodada (todos gravados juntos quando o sorteio foi publicado)
      // como o momento de fechamento, pra achar quem confirmou depois disso.
      const dataFechamento = jogosRodada.reduce((min, j) => (!min || j.created_at < min) ? j.created_at : min, null);
      const nomesDepoisSorteio = new Set();
      if (dataFechamento) {
        const { data: confirmsDepois } = await supabase.from("confirmacoes")
          .select("jogadores(nome)").eq("rodada_id", rodadaSelecionada.id)
          .eq("status", "confirmado").gt("created_at", dataFechamento);
        (confirmsDepois || []).forEach(c => { if (c.jogadores?.nome) nomesDepoisSorteio.add(c.jogadores.nome); });
      }

      const substituir = async (de, para, chave) => {
        const paraId = idPorNome(para);
        const updates = [];
        for (const jogo of jogosRodada) {
          if (chave && jogo.chave !== chave) continue;
          // Só reatribui jogos AINDA NÃO disputados. Um jogo com placar já
          // lançado é história real — trocar o nome dele credita/rouba uma
          // vitória de quem nunca jogou aquela partida (bug reportado:
          // jogador com 1 rodada disputada aparecendo com vitórias que não
          // eram dele nas telas de Estatísticas).
          if (jogo.placar_a !== null || jogo.placar_b !== null) continue;
          const campos = {};
          if (jogo.dupla_a_1 === de) { campos.dupla_a_1 = para; campos.dupla_a_1_id = paraId; }
          if (jogo.dupla_a_2 === de) { campos.dupla_a_2 = para; campos.dupla_a_2_id = paraId; }
          if (jogo.dupla_b_1 === de) { campos.dupla_b_1 = para; campos.dupla_b_1_id = paraId; }
          if (jogo.dupla_b_2 === de) { campos.dupla_b_2 = para; campos.dupla_b_2_id = paraId; }
          if (Object.keys(campos).length > 0) updates.push(supabase.from("jogos").update(campos).eq("id", jogo.id));
        }
        const resultados = await Promise.all(updates);
        return resultados.filter(r => r.error).map(r => r.error.message);
      };

      // Qualify e rodadas especiais têm chave única nos jogos (chave =
      // "qualify"/"especial"/"time_a"/"time_b" — nada a ver com Ouro/Prata do
      // jogador). A lógica de subida Ouro→Prata e o filtro chave="prata" só
      // fazem sentido numa rodada normal já dividida em duas chaves; nelas o
      // filtro nunca batia com nenhum jogo e a troca ficava silenciosamente
      // sem efeito (bug relatado: botão "funcionava" mas a tabela não mudava).
      const rodadaChaveUnica = rodadaSelecionada.tipo === "qualify" || rodadaSelecionada.tipo === "especial";

      if (rodadaChaveUnica) {
        const erros = await substituir(substAusente, substReserva, null);
        if (erros.length > 0) mostrarMensagem(`⚠️ Substituição feita, mas com erro(s): ${erros.join("; ")}`, "erro");
        else mostrarMensagem(`✅ ${substAusente} substituído por ${substReserva}.`);
      } else if (jogadorAusente.chave === "ouro") {
        const { data: rodAntData } = await supabase.from("rodadas").select("id,tipo").eq("status","finalizada").eq("liga", rodadaSelecionada.liga).order("numero",{ascending:false});
        const rodAntRef = rodAntData?.find(r => r.tipo !== "especial");
        if (!rodAntRef) { mostrarMensagem("Rodada anterior não encontrada.", "erro"); setSubstProcessando(false); return; }
        let rankPrata;
        if (rodAntRef.tipo === "qualify") {
          // Qualify não grava ranking_rodada — recalcula a classificação final
          // pra achar quem ficou na Prata (mesmos critérios de uma rodada normal).
          const { data: jogosQualify } = await supabase.from("jogos").select("*").eq("rodada_id", rodAntRef.id);
          const rankingQualify = calcularRankingQualify(jogosQualify || []);
          const ouroAlvoQualify = alvoOuroPorTotal(rankingQualify.length);
          rankPrata = rankingQualify.slice(ouroAlvoQualify).map((j, idx) => ({
            posicao: ouroAlvoQualify + idx + 1, jogadores: { nome: j.nome },
          }));
        } else {
          const { data } = await supabase.from("ranking_rodada")
            .select("posicao, jogadores(nome)").eq("rodada_id", rodAntRef.id).eq("chave", "prata")
            .order("posicao", {ascending: true});
          rankPrata = data || [];
        }
        const nomesNaPrata = new Set(jogosRodada.filter(j => j.chave === "prata").flatMap(j => [j.dupla_a_1,j.dupla_a_2,j.dupla_b_1,j.dupla_b_2].filter(Boolean)));
        const proximoQueSubiria = rankPrata?.find(r => {
          const nome = r.jogadores?.nome;
          return nomesNaPrata.has(nome) && !nomesDepoisSorteio.has(nome);
        })?.jogadores?.nome;
        if (!proximoQueSubiria) { mostrarMensagem("Não foi possível identificar quem sobe da Prata.", "erro"); setSubstProcessando(false); return; }
        const erros1 = await substituir(substAusente, proximoQueSubiria, "ouro");
        const erros2 = await substituir(proximoQueSubiria, substReserva, "prata");
        // A chave em `jogadores` (badge do perfil) não acompanha sozinha a
        // troca de dupla nos jogos — sem isso, quem sobe pra Ouro nesta
        // rodada continua marcado como Prata até a próxima rodada normal
        // recalcular subida/descida.
        const jogPromovido = jogadores.find(j => j.nome === proximoQueSubiria);
        const erroChave = jogPromovido
          ? (await supabase.from("jogadores").update({ chave: "ouro" }).eq("id", jogPromovido.id)).error?.message
          : null;
        const erros = [...erros1, ...erros2, ...(erroChave ? [erroChave] : [])];
        if (erros.length > 0) mostrarMensagem(`⚠️ Substituição feita, mas com erro(s): ${erros.join("; ")}`, "erro");
        else mostrarMensagem(`✅ ${substAusente} saiu | ${proximoQueSubiria} subiu para Ouro | ${substReserva} entrou na Prata`);
      } else {
        const erros = await substituir(substAusente, substReserva, "prata");
        if (erros.length > 0) mostrarMensagem(`⚠️ Substituição feita, mas com erro(s): ${erros.join("; ")}`, "erro");
        else mostrarMensagem(`✅ ${substAusente} substituído por ${substReserva} na Prata.`);
      }
      setModalSubst(false);
      setSubstAusente("");
      setSubstReserva("");
      await carregarJogos();
      setSubstProcessando(false);
    }

    async function gerarNovoConvite() {
      setGerandoConvite(true);
      const token = crypto.randomUUID();
      const expires_at = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const { error } = await supabase.from("convites").insert({ token, email: "", usado: false, criado_por: session?.user?.id || null, expires_at });
      if (error) mostrarMensagem("Erro ao gerar convite: " + error.message, "erro");
      else { mostrarMensagem("✅ Convite gerado!"); carregarConvites(); }
      setGerandoConvite(false);
    }

    function copiarLink(token) {
      const url = `https://resenha-bt.vercel.app/cadastro?token=${token}`;
      navigator.clipboard.writeText(url).then(() => mostrarMensagem("✅ Link copiado!"));
    }

    async function revogarConvite(id) {
      if (!confirm("Revogar este convite?")) return;
      const { error } = await supabase.from("convites").delete().eq("id", id);
      if (error) mostrarMensagem("Erro ao revogar.", "erro");
      else { mostrarMensagem("Convite revogado."); carregarConvites(); }
    }

    // ─── APROVAÇÕES ──────────────────────────────────────────────────────────
    async function carregarPendentes() {
      setLoadingPendentes(true);
      const { data } = await supabase.from("cadastros_pendentes").select("*").eq("status", "pendente").order("created_at", { ascending: true });
      setPendentes(data || []);
      setLoadingPendentes(false);
    }

    function setVinculacao(pendenteId, campo, valor) {
      setVinculacoes(v => ({ ...v, [pendenteId]: { ...v[pendenteId], [campo]: valor } }));
    }

    async function aprovarCadastro(pendente) {
      const vinc = vinculacoes[pendente.id];
      if (!vinc || (!vinc.jogadorId && !vinc.apelido)) {
        mostrarMensagem("Selecione um jogador existente ou informe o apelido para criar novo.", "erro");
        return;
      }
      if (vinc.tipo === "novo" && !vinc.apelido?.trim()) {
        mostrarMensagem("Informe o apelido do novo jogador.", "erro");
        return;
      }
      setAprovando(pendente.id);

      const { error } = await supabase.rpc("aprovar_cadastro", {
        p_pendente_id: pendente.id,
        p_jogador_id: vinc.tipo === "novo" ? null : vinc.jogadorId,
        p_novo_nome: vinc.tipo === "novo" ? vinc.apelido.trim() : null,
      });

      if (error) {
        const mensagemErro = error.code === "23505"
          ? `Já existe um jogador chamado "${vinc.apelido?.trim()}". Escolha outro apelido ou vincule ao jogador existente.`
          : error.message === "cadastro_ja_processado"
          ? "Esse cadastro já foi aprovado ou rejeitado (provavelmente por outro admin agora há pouco)."
          : "Erro ao aprovar: " + error.message;
        mostrarMensagem(mensagemErro, "erro");
      } else {
        mostrarMensagem(`✅ ${pendente.nome} aprovado e vinculado!`);
        setVinculacoes(v => { const n = { ...v }; delete n[pendente.id]; return n; });
        carregarPendentes();
        carregarJogadores();
      }
      setAprovando(null);
    }

    async function rejeitarCadastro(pendente) {
      if (!confirm(`Rejeitar cadastro de ${pendente.nome}?`)) return;
      setAprovando(pendente.id);
      const { error } = await supabase.from("cadastros_pendentes").update({ status: "rejeitado" }).eq("id", pendente.id);
      if (error) mostrarMensagem("Erro ao rejeitar: " + error.message, "erro");
      else { mostrarMensagem(`${pendente.nome} rejeitado.`); carregarPendentes(); }
      setAprovando(null);
    }

    // ─── ATLETAS ─────────────────────────────────────────────────────────────
    async function carregarAtletas() {
      setLoadingAtletas(true);
      const { data } = await supabase.from("jogadores").select("*").order("nome", { ascending: true });
      setAtletas(data || []);
      setLoadingAtletas(false);
    }

    // Cria um atleta sem acesso ao app (user_id nulo) — mesmo formato dos
    // jogadores criados à mão: ativo, sem apelido. Quando ele se cadastrar,
    // o cadastro é vinculado a este perfil na aba Aprovações.
    async function criarAtleta() {
      const nome = novoAtletaNome.trim().replace(/\s+/g, " ");
      if (!nome) { mostrarMensagem("Informe o nome do atleta.", "erro"); return; }
      setCriandoAtleta(true);
      const { data: criado, error } = await supabase.from("jogadores")
        .insert({ nome, chave: novoAtletaChave, ativo: true }).select("id").single();
      if (error) {
        // 23505 = índice único de nome (lower(trim(nome))).
        mostrarMensagem(error.code === "23505" ? `Já existe um atleta chamado "${nome}".` : "Erro ao criar atleta: " + error.message, "erro");
      } else {
        let resumo = `✅ Atleta ${nome} criado (${novoAtletaChave}).`;
        const rodadaAberta = rodadas.find(r => r.status === "ativa") || rodadas.find(r => r.status === "proxima");
        if (novoAtletaLista !== "nenhuma" && rodadaAberta) {
          const { error: erroLista } = await supabase.rpc("admin_adicionar_confirmacao", {
            p_jogador_id: criado.id, p_rodada_id: rodadaAberta.id, p_status: novoAtletaLista,
          });
          if (erroLista) mostrarMensagem(`Atleta ${nome} criado, mas não entrou na lista: ${erroLista.message}`, "erro");
          else resumo += ` Entrou na ${nomeRodada(rodadaAberta)} (${novoAtletaLista === "confirmado" ? "lista principal" : "lista de espera"}).`;
          if (!erroLista) mostrarMensagem(resumo);
        } else if (novoAtletaLista !== "nenhuma") {
          mostrarMensagem(`Atleta ${nome} criado, mas não há rodada aberta para colocá-lo.`, "erro");
        } else {
          mostrarMensagem(resumo);
        }
        setNovoAtletaNome("");
        setNovoAtletaLista("nenhuma");
        carregarAtletas();
      }
      setCriandoAtleta(false);
    }

    async function revogarAcesso(jogador) {
      if (!confirm(`Revogar acesso de ${jogador.nome}? O jogador não conseguirá mais fazer login.`)) return;
      const { error } = await supabase.from("jogadores").update({ user_id: null, apelido: null }).eq("id", jogador.id);
      if (error) mostrarMensagem("Erro ao revogar: " + error.message, "erro");
      else { mostrarMensagem(`✅ Acesso de ${jogador.nome} revogado.`); carregarAtletas(); }
    }

    // Rodada de referência pra registrar uma punição: a ativa, senão a
    // próxima — mesmo padrão já usado em outros pontos do arquivo (linhas
    // 171/175/1088) pra achar "a rodada atual" a partir do state `rodadas`.
    function rodadaReferenciaPunicao() {
      return rodadas.find(r => r.status === "ativa") || rodadas.find(r => r.status === "proxima") || null;
    }

    async function carregarPunicoes() {
      setLoadingPunicoes(true);
      const liga = await buscarLigaAtual();
      const lista = await buscarPunicoesLiga(liga);
      setPunicoes(lista);
      setLoadingPunicoes(false);
    }

    async function registrarAtraso(jogador) {
      const rodadaRef = rodadaReferenciaPunicao();
      if (!rodadaRef) { mostrarMensagem("Nenhuma rodada ativa/próxima encontrada.", "erro"); return; }
      setProcessandoPunicaoId(jogador.id);
      const atrasosAnteriores = contarAtrasos(jogador.id, punicoes);
      const { error } = await supabase.from("punicoes").insert({
        jogador_id: jogador.id, tipo: "atraso",
        rodada_id: rodadaRef.id, rodada_numero: rodadaRef.numero, liga: rodadaRef.liga,
      });
      if (error) { mostrarMensagem("Erro ao registrar atraso: " + error.message, "erro"); setProcessandoPunicaoId(null); return; }

      // 2º atraso (ou mais) na liga = suspensão automática de 1 rodada.
      if (atrasosAnteriores + 1 >= 2) {
        await supabase.from("punicoes").insert({
          jogador_id: jogador.id, tipo: "suspensao", motivo: "2 atrasos acumulados",
          rodada_id: rodadaRef.id, rodada_numero: rodadaRef.numero, liga: rodadaRef.liga, quantidade_rodadas: 1,
        });
        await enviarNotificacao("🚫 Suspensão aplicada", `Você acumulou 2 atrasos e está suspenso na Rodada ${rodadaRef.numero + 1}.`, "/confirmacao", [jogador.id]);
        mostrarMensagem(`🚫 ${jogador.nome} atingiu 2 atrasos — suspenso por 1 rodada.`);
      } else {
        await enviarNotificacao("⚠️ Notificação de atraso", "Você chegou atrasado e recebeu uma notificação. 2 atrasos geram suspensão de 1 rodada.", "/confirmacao", [jogador.id]);
        mostrarMensagem(`⚠️ Atraso registrado para ${jogador.nome}.`);
      }
      await carregarPunicoes();
      setProcessandoPunicaoId(null);
    }

    async function registrarFalta(jogador) {
      const rodadaRef = rodadaReferenciaPunicao();
      if (!rodadaRef) { mostrarMensagem("Nenhuma rodada ativa/próxima encontrada.", "erro"); return; }
      if (!confirm(`Registrar falta sem aviso/justificativa/substituto de ${jogador.nome}? Isso aplica suspensão de 2 rodadas.`)) return;
      setProcessandoPunicaoId(jogador.id);
      const { error } = await supabase.from("punicoes").insert({
        jogador_id: jogador.id, tipo: "suspensao", motivo: "falta sem aviso/justificativa/substituto",
        rodada_id: rodadaRef.id, rodada_numero: rodadaRef.numero, liga: rodadaRef.liga, quantidade_rodadas: 2,
      });
      if (error) { mostrarMensagem("Erro ao registrar falta: " + error.message, "erro"); setProcessandoPunicaoId(null); return; }
      await enviarNotificacao("🚫 Suspensão aplicada", `Falta sem aviso registrada — você está suspenso até a Rodada ${rodadaRef.numero + 2}.`, "/confirmacao", [jogador.id]);
      mostrarMensagem(`🚫 Falta registrada — ${jogador.nome} suspenso por 2 rodadas.`);
      await carregarPunicoes();
      setProcessandoPunicaoId(null);
    }

    async function removerPunicao(punicao) {
      if (!confirm("Remover esta punição?")) return;
      const { error } = await supabase.from("punicoes").delete().eq("id", punicao.id);
      if (error) { mostrarMensagem("Erro ao remover: " + error.message, "erro"); return; }
      mostrarMensagem("Punição removida.");
      await carregarPunicoes();
    }

    async function carregarListaEspera() {
      const rodadaProx = rodadas.find(r => r.status === "proxima" || r.status === "ativa");
      if (!rodadaProx) { setListaEsperaAdmin([]); return; }
      const { data } = await supabase
        .from("confirmacoes")
        .select("*, jogadores(nome, chave)")
        .eq("rodada_id", rodadaProx.id)
        .eq("status", "espera")
        .order("created_at", { ascending: true });
      setListaEsperaAdmin(data || []);
    }

    // ─── ENCERRAR TEMPORADA ──────────────────────────────────────────────────
    // Arquiva a classificação final da liga atual em `temporadas` e cria a
    // rodada de Qualify da liga nova (não a Rodada 1 direto — como ninguém
    // tem chave definida ainda, primeiro roda-se um qualify de chave única
    // pra decidir quem vai pra Ouro/Prata; ver processarQualify()).
    // NÃO apaga nada de rodadas/jogos/pontuacao — fica guardado como
    // histórico total, acessível depois.
    // Badge "Sempre Presente": jogador ativo que jogou de verdade (apareceu
    // em ranking_rodada, não só "falta com pontos:0") em TODAS as rodadas
    // normais finalizadas da temporada que está encerrando, desde que ele
    // já estava cadastrado. Exige pelo menos 3 rodadas elegíveis pra não
    // premiar quem entrou faltando 1-2 rodadas pro fim da temporada.
    async function premiarPresencaPerfeita(liga) {
      const { data: rodadasLiga } = await supabase.from("rodadas").select("id, created_at")
        .eq("liga", liga).eq("status", "finalizada").neq("tipo", "especial");
      if (!rodadasLiga || rodadasLiga.length === 0) return;

      const { data: rankingsLiga } = await supabase.from("ranking_rodada").select("jogador_id, rodada_id")
        .in("rodada_id", rodadasLiga.map(r => r.id));
      const jogouPorJogador = {};
      for (const r of (rankingsLiga || [])) {
        if (!jogouPorJogador[r.jogador_id]) jogouPorJogador[r.jogador_id] = new Set();
        jogouPorJogador[r.jogador_id].add(r.rodada_id);
      }

      const ultimaRodadaId = rodadasLiga[rodadasLiga.length - 1].id;
      const badgesPresenca = [];
      for (const jog of jogadores.filter(j => j.ativo)) {
        const rodadasElegiveis = rodadasLiga.filter(r => new Date(jog.created_at) <= new Date(r.created_at));
        if (rodadasElegiveis.length < 3) continue;
        const jogou = jogouPorJogador[jog.id] || new Set();
        if (rodadasElegiveis.every(r => jogou.has(r.id))) {
          badgesPresenca.push({ jogador_id: jog.id, rodada_id: ultimaRodadaId, tipo: "sempre_presente" });
        }
      }
      if (badgesPresenca.length > 0) {
        await supabase.from("badges").upsert(badgesPresenca, { onConflict: "jogador_id,rodada_id,tipo", ignoreDuplicates: true });
      }
    }

    async function encerrarTemporada() {
      if (!novaLigaNome.trim()) { mostrarMensagem("Digite o nome da nova liga.", "erro"); return; }
      setEncerrandoTemporada(true);

      const { liga: ligaAtual, lista: classificacaoFinal } = await buscarClassificacaoTemporadaAtual({ comDescarte: false });
      if (!ligaAtual) { mostrarMensagem("Nenhuma liga em andamento encontrada.", "erro"); setEncerrandoTemporada(false); return; }
      if (classificacaoFinal.length === 0) { mostrarMensagem("A liga atual ainda não tem pontuação registrada.", "erro"); setEncerrandoTemporada(false); return; }

      const ano = new Date().getFullYear();
      const registros = classificacaoFinal.map(j => ({
        jogador_id: j.id, nome_torneio: ligaAtual, ano,
        pontos: j.pontos, posicao: j.posicao, chave: j.chave, status: "finalizado",
      }));
      const { error: erroArquivo } = await supabase.from("temporadas").insert(registros);
      if (erroArquivo) { mostrarMensagem("Erro ao arquivar temporada: " + erroArquivo.message, "erro"); setEncerrandoTemporada(false); return; }

      await premiarPresencaPerfeita(ligaAtual);

      if (resetarChaveNovaLiga) {
        // Chave antiga não tem mais sentido até o qualify decidir a nova —
        // reseta pra prata só pra não exibir badge desatualizado por aí.
        // `id` é uuid — `.neq("id", "")` gera `id=neq.` (string vazia não é
        // uuid válido) e o Postgres rejeita com 400 antes de atualizar
        // qualquer linha. `.not("id", "is", null)` é sempre verdadeiro
        // (id é PK not-null) e funciona em qualquer tipo de coluna.
        const { error: erroReset } = await supabase.from("jogadores").update({ chave: "prata" }).not("id", "is", null);
        if (erroReset) { mostrarMensagem("Temporada arquivada, mas houve erro ao resetar chaves: " + erroReset.message, "erro"); setEncerrandoTemporada(false); return; }
      }

      const { error: erroNovaRodada } = await supabase.from("rodadas").insert({
        numero: 0, data: proximoSabadoISO(), status: "proxima",
        liga: novaLigaNome.trim(), tipo: "qualify",
      });
      if (erroNovaRodada) { mostrarMensagem("Temporada arquivada, mas houve erro ao criar o qualify: " + erroNovaRodada.message, "erro"); setEncerrandoTemporada(false); return; }

      mostrarMensagem(`✅ "${ligaAtual}" arquivada! "${novaLigaNome.trim()}" começou — rodada de Qualify criada (define Ouro/Prata).`);
      setConfirmandoEncerramento(false);
      setVerEncerrarTemporada(false);
      setNovaLigaNome("");
      await carregarRodadas();
      await carregarJogadores();
      setEncerrandoTemporada(false);
    }

    // Processa o resultado do qualify: define chave Ouro/Prata de cada
    // jogador pelo ranking (mesmos critérios de pontos/desempate de uma
    // rodada normal — ver calcularRankingQualify) e cria a Rodada 1 de
    // verdade. Não grava nada em pontuacao/ranking_rodada/badges — o
    // qualify não conta pra pontuação da temporada, só decide a chave
    // inicial.
    async function processarQualify() {
      if (!rodadaSelecionada || rodadaSelecionada.tipo !== "qualify") return;
      setFechandoLista(true);

      const { data: jogosQualify } = await supabase.from("jogos").select("*").eq("rodada_id", rodadaSelecionada.id);
      if (!jogosQualify || jogosQualify.length === 0) { mostrarMensagem("Nenhum jogo do qualify encontrado.", "erro"); setFechandoLista(false); return; }
      const semPlacar = jogosQualify.filter(j => j.placar_a === null || j.placar_b === null);
      if (semPlacar.length > 0) { mostrarMensagem(`Ainda faltam ${semPlacar.length} jogo(s) do qualify sem placar.`, "erro"); setFechandoLista(false); return; }

      const ranking = calcularRankingQualify(jogosQualify);
      const ouroAlvo = alvoOuroPorTotal(ranking.length);
      const nomesOuro = new Set(ranking.slice(0, ouroAlvo).map(j => j.nome));

      const erros = [];
      for (const j of ranking) {
        const jog = jogadores.find(jg => jg.nome === j.nome);
        if (!jog) continue;
        const { error } = await supabase.from("jogadores").update({ chave: nomesOuro.has(j.nome) ? "ouro" : "prata" }).eq("id", jog.id);
        if (error) erros.push(`${j.nome}: ${error.message}`);
      }
      if (erros.length > 0) { mostrarMensagem("Erros ao definir chave: " + erros.join(", "), "erro"); setFechandoLista(false); return; }

      await supabase.from("rodadas").update({ status: "finalizada" }).eq("id", rodadaSelecionada.id);

      const { error: erroRodada1 } = await supabase.from("rodadas").insert({
        numero: 1, data: proximoSabadoISO(), status: "proxima",
        liga: rodadaSelecionada.liga, tipo: "normal",
      });
      if (erroRodada1) { mostrarMensagem("Chaves definidas, mas houve erro ao criar a Rodada 1: " + erroRodada1.message, "erro"); setFechandoLista(false); return; }

      mostrarMensagem(`✅ Qualify processado! ${nomesOuro.size} na Ouro, ${ranking.length - nomesOuro.size} na Prata. Rodada 1 criada.`);
      await carregarRodadas();
      await carregarJogadores();
      setFechandoLista(false);
    }

    // ─── FECHAR LISTA DO QUALIFY (chave única, sem Ouro/Prata) ──────────────
    async function prepararFechamentoQualify() {
      const agora = new Date();
      const foraDoPrazo = agora.getDay() !== 5 || agora.getHours() < 14;

      const { data: proximasRodadas } = await supabase.from("rodadas").select("*")
        .eq("status", "proxima").eq("tipo", "qualify").limit(1);
      const rodadaAlvo = proximasRodadas?.[0];
      if (!rodadaAlvo) { mostrarMensagem("Nenhum qualify pendente encontrado.", "erro"); return; }

      const { data: confirmadosAtuais } = await supabase.from("confirmacoes").select("id")
        .eq("rodada_id", rodadaAlvo.id).eq("status", "confirmado");
      const totalConfirmados = confirmadosAtuais?.length || 0;
      const vagas = formatoRodada.total - totalConfirmados;
      if (vagas > 0) {
        const { data: listaEspera } = await supabase.from("confirmacoes").select("id")
          .eq("rodada_id", rodadaAlvo.id).eq("status", "espera")
          .order("created_at", { ascending: true }).limit(vagas);
        if (listaEspera && listaEspera.length > 0) {
          for (const c of listaEspera) await supabase.from("confirmacoes").update({ status: "confirmado" }).eq("id", c.id);
          mostrarMensagem(`✅ ${listaEspera.length} jogador(es) promovido(s) da lista de espera.`);
        }
      }

      const { data: confirmacoes } = await supabase.from("confirmacoes").select("*, jogadores(id, nome)")
        .eq("rodada_id", rodadaAlvo.id).eq("status", "confirmado").order("created_at", { ascending: true });
      const nomes = (confirmacoes || []).map(c => c.jogadores?.nome).filter(Boolean);

      if (nomes.length < 12 || nomes.length % 4 !== 0) {
        mostrarMensagem(`Qualify precisa de um total múltiplo de 4 (mínimo 12). Hoje tem ${nomes.length} confirmado(s).`, "erro");
        return;
      }

      setPreviewFechamentoQualify({ rodada: rodadaAlvo, jogadores: nomes, foraDoPrazo });
    }

    async function confirmarFechamentoQualify() {
      if (!previewFechamentoQualify) return;
      setFechandoLista(true);
      const { rodada, jogadores: nomes } = previewFechamentoQualify;

      const sorteio = gerarSorteioQualify(nomes);
      if (!sorteio) { mostrarMensagem("Erro ao gerar sorteio do qualify.", "erro"); setFechandoLista(false); return; }

      const inserts = sorteio.flatMap((rj, ri) => rj.map(([a1, a2, b1, b2]) => ({
        rodada_id: rodada.id, numero_rodada: rodada.numero, dupla_a_1: a1, dupla_a_2: a2, dupla_b_1: b1, dupla_b_2: b2,
        dupla_a_1_id: idPorNome(a1), dupla_a_2_id: idPorNome(a2), dupla_b_1_id: idPorNome(b1), dupla_b_2_id: idPorNome(b2),
        placar_a: null, placar_b: null, chave: "qualify", rodada_interna: ri + 1,
      })));

      await supabase.from("jogos").delete().eq("rodada_id", rodada.id).is("placar_a", null);
      const { error: erroInsert } = await supabase.from("jogos").insert(inserts);
      if (erroInsert) { mostrarMensagem("Erro ao salvar jogos do qualify: " + erroInsert.message, "erro"); setFechandoLista(false); return; }

      await supabase.from("rodadas").update({ status: "ativa" }).eq("id", rodada.id);
      await carregarRodadas();
      setPreviewFechamentoQualify(null);
      setFechandoLista(false);
      mostrarMensagem(`✅ Qualify publicado com ${nomes.length} jogadores!`);
    }

    async function imprimirRodada(chave) {
      if (!rodadaSelecionada) { mostrarMensagem("Selecione uma rodada primeiro.", "erro"); return; }
      // Abre a janela ANTES do await para não ser bloqueado pelo Safari
      const win = window.open("", "_blank")
      if (!win) { mostrarMensagem("Permita pop-ups para imprimir.", "erro"); return; }
      win.document.write("<html><body><p>Carregando...</p></body></html>")
      const { data: jogosChave } = await supabase.from("jogos").select("*")
        .eq("rodada_id", rodadaSelecionada.id).eq("chave", chave).order("rodada_interna")
      if (!jogosChave || jogosChave.length === 0) { win.close(); mostrarMensagem("Nenhum jogo na chave " + chave, "erro"); return; }
      const gruposMap = {}
      jogosChave.forEach(j => { const r = j.rodada_interna || 1; if (!gruposMap[r]) gruposMap[r] = []; gruposMap[r].push(j); })
      const grupos = Object.keys(gruposMap).map(Number).sort((a,b) => a-b)
      const corChave = chave === "ouro" ? "#c9a227" : "#8e9eab"
      const nomeChave = chave === "ouro" ? "CHAVE OURO" : "CHAVE PRATA"
      const dataRodada = rodadaSelecionada ? new Date(rodadaSelecionada.data + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" }) : ""
      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Resenha BT - R${rodadaSelecionada?.numero} - ${nomeChave}</title><style>@page{size:A4;margin:8mm}*{margin:0;padding:0;box-sizing:border-box}body{font-family:Arial,sans-serif;color:#1a1a1a;font-size:11px}.header{display:flex;align-items:center;gap:10px;border-bottom:2px solid ${corChave};padding-bottom:6px;margin-bottom:10px}.header img{width:40px;height:40px;border-radius:8px}.header h1{font-size:16px;color:${corChave};letter-spacing:2px;font-weight:900}.header h2{font-size:11px;color:#444;margin-top:1px}.header h3{font-size:10px;color:#888;margin-top:1px}.ri{margin-bottom:10px;break-inside:avoid}.ri-titulo{background:${corChave}22;border-left:3px solid ${corChave};padding:3px 8px;font-size:9px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${corChave};margin-bottom:4px}.jogo{display:flex;align-items:center;padding:5px 8px;border:1px solid #e0e0e0;border-radius:5px;margin-bottom:3px;background:#fafafa}.dupla{flex:1}.j1{font-size:11px;font-weight:700}.j2{font-size:9px;color:#666;margin-top:1px}.placar{display:flex;align-items:center;gap:6px;padding:0 10px}.pbox{width:32px;height:28px;border:2px solid #ccc;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:14px;color:#ccc}.vs{font-size:9px;color:#999;font-weight:700}</style></head><body><div class="header"><img src="https://resenha-bt.vercel.app/logo.png" onerror="this.style.display='none'"/><div><h1>RESENHA BT</h1><h2>Rodada ${rodadaSelecionada?.numero} — ${nomeChave} · ${jogosChave.length} jogos</h2><h3>${dataRodada} · 08h00 · ${rodadaSelecionada?.local || 'Lake Beach Sports, Londrina'}</h3></div></div>${grupos.map(gi => `<div class="ri"><div class="ri-titulo">Rodada ${gi}</div>${gruposMap[gi].map(j => `<div class="jogo"><div class="dupla"><div class="j1">${j.dupla_a_1}</div><div class="j2">${j.dupla_a_2||""}</div></div><div class="placar"><div class="pbox"></div><div class="vs">×</div><div class="pbox"></div></div><div class="dupla" style="text-align:right"><div class="j1">${j.dupla_b_1}</div><div class="j2">${j.dupla_b_2||""}</div></div></div>`).join("")}</div>`).join("")}<div style='text-align:center;margin-top:12px;display:none' class='no-print'><button onclick='window.close()' style='padding:8px 20px;border:1px solid #ccc;border-radius:6px;cursor:pointer;font-size:12px'>✕ Fechar</button></div><style>@media print{.no-print{display:none!important}}@media screen{.no-print{display:block!important}}</style><script>window.onload=()=>{window.print()}</script></body></html>`
      win.document.open()
      win.document.write(html)
      win.document.close()
    }

    async function expandirFormato(novoFormato) {
      setFormatoRodadaPersistido(novoFormato);
      const liga = await buscarLigaAtual();
      let query = supabase.from("rodadas").select("id").in("status", ["ativa", "proxima"]).order("numero", { ascending: true }).limit(1);
      if (liga) query = query.eq("liga", liga);
      const { data: aberta } = await query;
      if (aberta?.[0]) {
        await supabase.from("rodadas").update({ vagas_total: novoFormato.total }).eq("id", aberta[0].id);
        await carregarRodadas();
      }
      mostrarMensagem(`✅ Formato ${novoFormato.label} atletas selecionado! Use o botão "Promover para Lista Principal" para subir atletas da espera.`);
    }

    async function promoverListaEspera() {
      const rodadaProx = rodadas.find(r => r.status === "proxima" || r.status === "ativa");
      if (!rodadaProx) { mostrarMensagem("Nenhuma rodada próxima encontrada.", "erro"); return; }

      // Sorteio já publicado: promover aqui NÃO mexe nos jogos já sorteados,
      // então o jogador entraria "confirmado" sem estar em nenhuma dupla.
      // Use "Substituir jogador" ou refaça o sorteio nesse caso.
      if (rodadaProx.status === "ativa") {
        mostrarMensagem("O sorteio desta rodada já foi publicado. Promover agora não coloca o jogador em nenhum jogo — use \"Substituir jogador\" ou refaça o sorteio.", "erro");
        return;
      }
      setPromovendo(true);

      // Conta confirmados atuais
      const { data: confirmados } = await supabase
        .from("confirmacoes").select("id")
        .eq("rodada_id", rodadaProx.id).eq("status", "confirmado");
      const total = confirmados?.length || 0;
      const vagas = formatoRodada.total - total;

      if (vagas <= 0) {
        mostrarMensagem(`Lista principal já está completa (${formatoRodada.total}/${formatoRodada.total}).`, "info");
        setPromovendo(false); return;
      }
      if (listaEsperaAdmin.length === 0) {
        mostrarMensagem("Lista de espera está vazia.", "info");
        setPromovendo(false); return;
      }

      const promover = listaEsperaAdmin.slice(0, vagas);
      for (const c of promover) {
        await supabase.from("confirmacoes").update({ status: "confirmado" }).eq("id", c.id);
        const jogId = c.jogadores?.id || c.jogador_id;
        if (jogId) {
          await enviarPush({ jogadorIds: [jogId], title: "Voce entrou na lista!", body: "Voce foi promovido da lista de espera para a lista principal. Ate sabado!", url: "/confirmacao" });
        }
      }
      mostrarMensagem(`✅ ${promover.length} jogador(es) promovido(s) da lista de espera!`);
      await carregarListaEspera();
      setPromovendo(false);
    }

    // Na especial: dupla A = Time A, dupla B = Time B (fixo, independente da aba)
    function renderSelectJogador({ value, onChange, placeholder, dupla }) {
      let lista;
      if (rodadaSelecionada?.tipo === "especial") {
        // dupla "a" mostra Time A, dupla "b" mostra Time B
        const time = dupla === "a" ? "time_a" : "time_b";
        lista = (timesEspecial[time] || []).map(nome => ({ key: nome, label: nome }));
      } else {
        lista = jogadores.map(j => ({ key: j.id, label: j.nome + " (" + j.chave + ")" }));
      }
      return (
        <select value={value} onChange={(e) => onChange(e.target.value)} style={styles.select}>
          <option value="">{placeholder || "— selecionar —"}</option>
          {lista.map(j => <option key={j.key} value={dupla ? j.label.split(" (")[0] : j.label}>{j.label}</option>)}
        </select>
      );
    }

    const rodadaProxima = rodadas.find(r => r.status === "proxima");

    return (
      <div style={styles.container}>
        <div style={styles.header}>
          <div style={styles.headerIcon}>⚙️</div>
          <div>
            <h1 style={styles.titulo}>Painel Admin</h1>
            <p style={styles.subtitulo}>Sorteio, resultados, pontuação e convites</p>
          </div>
        </div>

        {mensagem && (
          <div style={{ ...styles.mensagem, background: mensagem.tipo === "erro" ? "#c0392b" : "#27ae60" }}>
            {mensagem.texto}
          </div>
        )}

        {/* ── PROMOVER LISTA DE ESPERA ── */}
        {listaEsperaAdmin.length > 0 && !previewFechamento && (
          <div style={{ ...styles.cardDestaque, borderColor: "#2980b9" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <span style={{ fontSize: 24 }}>⏳</span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15, color: "#4a9ad4" }}>Lista de Espera</div>
                <div style={{ fontSize: 12, color: "#7fb89a" }}>{listaEsperaAdmin.length} jogador(es) aguardando</div>
              </div>
            </div>
            <div style={{ marginBottom: 12 }}>
              {listaEsperaAdmin.map((c, i) => (
                <div key={c.id} style={{ fontSize: 13, color: "#c8e6c9", padding: "3px 0", borderBottom: "1px solid #1e3d2a" }}>
                  {i + 1}. {c.jogadores?.nome} <span style={{ fontSize: 11, color: "#5a8a6a" }}>({c.jogadores?.chave})</span>
                </div>
              ))}
            </div>
            <button onClick={promoverListaEspera} disabled={promovendo} style={{ ...styles.btnSalvar, background: "#2980b9" }}>
              {promovendo ? "Promovendo..." : "⬆️ Promover para Lista Principal"}
            </button>
          </div>
        )}

        <div style={{ background: "#1a3020", border: "1px solid #2a5a3a", borderRadius: 12, padding: 16, marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: "#7fb89a", marginBottom: 10 }}>👥 Formato da Rodada</div>
          <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
            {FORMATOS_RODADA.map(f => (
              <button key={f.label} onClick={() => expandirFormato(f)} style={{
                flex: 1, padding: "10px 4px", borderRadius: 8, border: "none", cursor: "pointer",
                fontWeight: 700, fontSize: 14, textAlign: "center",
                background: formatoRodada.total === f.total ? "#c9a227" : "rgba(255,255,255,0.08)",
                color: formatoRodada.total === f.total ? "#0d2b1a" : "rgba(255,255,255,0.5)",
              }}>
                <div>{f.label}</div>
                <div style={{ fontSize: 10, fontWeight: 400, opacity: 0.8 }}>{f.sub}</div>
              </button>
            ))}
          </div>
          <div style={{ fontSize: 11, color: "rgba(255,255,255,0.3)" }}>
            Ao expandir, atletas da lista de espera são promovidos automaticamente
          </div>
        </div>

        <div style={{ background: "#1a3020", border: "1px solid #2a5a3a", borderRadius: 12, padding: 16, marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: "#7fb89a", marginBottom: 10 }}>📢 Lembretes de Confirmacao</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button onClick={() => enviarLembrete("Faltam 2 dias!", "A lista de confirmacao fecha na quarta as 10h. Confirme sua presenca!")} style={{ flex: 1, background: "#1a3a20", border: "1px solid #2a5a3a", borderRadius: 8, color: "#7fb89a", padding: "8px 4px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
              📅 2 dias
            </button>
            <button onClick={() => enviarLembrete("Falta 1 dia!", "A lista fecha amanha as 10h. Confirme sua presenca!")} style={{ flex: 1, background: "#1a3a20", border: "1px solid #2a5a3a", borderRadius: 8, color: "#7fb89a", padding: "8px 4px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
              📅 1 dia
            </button>
            <button onClick={() => enviarLembrete("Ultimas 12 horas!", "A lista fecha hoje as 10h. Corra e confirme sua presenca!")} style={{ flex: 1, background: "#1a3a20", border: "1px solid #2a5a3a", borderRadius: 8, color: "#c0392b", padding: "8px 4px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
              ⚡ 12h
            </button>
          </div>
        </div>

        {rodadaProxima && rodadaProxima.tipo === "qualify" && !previewFechamentoQualify && (
          <div style={styles.cardDestaque}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <span style={{ fontSize: 24 }}>🎲</span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15, color: ouro }}>Fechar Lista do Qualify</div>
                <div style={{ fontSize: 12, color: "#7fb89a" }}>Sorteia numa chave única — decide quem vai pra Ouro/Prata depois</div>
              </div>
            </div>
            <p style={styles.infoText}>Fecha as confirmações e publica o sorteio do qualify (chave única, sem Ouro/Prata ainda).</p>
            <button onClick={prepararFechamentoQualify} style={styles.btnFechar}>🎲 Fechar Lista e Gerar Sorteio do Qualify</button>
          </div>
        )}

        {previewFechamentoQualify && (
          <div style={styles.cardDestaque}>
            <h2 style={{ ...styles.cardTitulo, color: ouro }}>🎲 Confirmar Qualify</h2>
            {previewFechamentoQualify.foraDoPrazo && (
              <div style={{ background: "#3a2000", border: "1px solid #c9a227", borderRadius: 8, padding: "8px 12px", marginBottom: 12, fontSize: 12, color: "#c9a227" }}>
                ⚠️ Hoje não é sexta-feira após 14h. Pode continuar mesmo assim.
              </div>
            )}
            <div style={{ fontSize: 13, color: "#7fb89a", marginBottom: 12 }}>
              <strong style={{ color: "#c8e6c9" }}>{previewFechamentoQualify.jogadores.length}</strong> jogadores confirmados (chave única)
            </div>
            <div style={{ marginBottom: 16 }}>
              {previewFechamentoQualify.jogadores.map((nome, i) => <div key={i} style={{ fontSize: 12, color: "#e8f5e9", padding: "3px 0", borderBottom: "1px solid #1e3d2a" }}>{i + 1}. {nome}</div>)}
            </div>
            <div style={styles.botoesForm}>
              <button onClick={confirmarFechamentoQualify} disabled={fechandoLista} style={styles.btnSalvar}>{fechandoLista ? "Processando..." : "✅ Confirmar e Publicar Qualify"}</button>
              <button onClick={() => setPreviewFechamentoQualify(null)} disabled={fechandoLista} style={styles.btnCancelar}>✕ Cancelar</button>
            </div>
          </div>
        )}

        {rodadaProxima && rodadaProxima.tipo !== "qualify" && !previewFechamento && (
          <div style={styles.cardDestaque}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <span style={{ fontSize: 24 }}>🔒</span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15, color: ouro }}>Fechar Lista e Sortear</div>

                <div style={{ fontSize: 12, color: "#7fb89a" }}>Rodada {rodadaProxima.numero} — Faça isso sexta-feira às 14h</div>
              </div>
            </div>
            <p style={styles.infoText}>Fecha as confirmações, monta as chaves e publica o sorteio para todos.</p>
            <button onClick={prepararFechamento} style={styles.btnFechar}>🔒 Fechar Lista e Gerar Sorteio</button>
          </div>
        )}

        {previewFechamento && (
          <div style={styles.cardDestaque}>
            <h2 style={{ ...styles.cardTitulo, color: ouro }}>🔒 Confirmar Fechamento — Rodada {previewFechamento.rodada.numero}</h2>
            {previewFechamento.foraDoPrazo && (
              <div style={{ background: "#3a2000", border: "1px solid #c9a227", borderRadius: 8, padding: "8px 12px", marginBottom: 12, fontSize: 12, color: "#c9a227" }}>
                ⚠️ Hoje não é sexta-feira após 14h. Pode continuar mesmo assim.
              </div>
            )}
            <div style={{ fontSize: 13, color: "#7fb89a", marginBottom: 12 }}>
              <strong style={{ color: "#c8e6c9" }}>{previewFechamento.total}</strong> jogadores confirmados
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: ouro, marginBottom: 8, textTransform: "uppercase", letterSpacing: 1 }}>🥇 Ouro ({previewFechamento.ouro.length})</div>
                {previewFechamento.ouro.map((nome, i) => <div key={i} style={{ fontSize: 12, color: "#e8f5e9", padding: "3px 0", borderBottom: "1px solid #1e3d2a" }}>{i + 1}. {nome}</div>)}
              </div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: prata, marginBottom: 8, textTransform: "uppercase", letterSpacing: 1 }}>🥈 Prata ({previewFechamento.prata.length})</div>
                {previewFechamento.prata.map((nome, i) => <div key={i} style={{ fontSize: 12, color: "#e8f5e9", padding: "3px 0", borderBottom: "1px solid #1e3d2a" }}>{i + 1}. {nome}</div>)}
              </div>
            </div>
            <div style={styles.botoesForm}>
              <button onClick={confirmarFechamento} disabled={fechandoLista} style={styles.btnSalvar}>{fechandoLista ? "Processando..." : "✅ Confirmar e Publicar"}</button>
              <button onClick={() => setPreviewFechamento(null)} disabled={fechandoLista} style={styles.btnCancelar}>✕ Cancelar</button>
            </div>
          </div>
        )}

        <div style={styles.abas}>
          <button onClick={() => setAbaAtiva("jogos")} style={{ ...styles.aba, ...(abaAtiva === "jogos" ? styles.abaAtiva : {}) }}>🎾 Jogos</button>
          <button onClick={() => setAbaAtiva("convites")} style={{ ...styles.aba, ...(abaAtiva === "convites" ? styles.abaAtiva : {}) }}>🔗 Convites</button>
          <button onClick={() => setAbaAtiva("aprovacoes")} style={{ ...styles.aba, ...(abaAtiva === "aprovacoes" ? styles.abaAtiva : {}) }}>
            👤 Aprovações {pendentes.length > 0 && <span style={styles.badge}>{pendentes.length}</span>}
          </button>
          <button onClick={() => setAbaAtiva("atletas")} style={{ ...styles.aba, ...(abaAtiva === "atletas" ? styles.abaAtiva : {}) }}>👥 Atletas</button>
          <button onClick={() => setAbaAtiva("punicoes")} style={{ ...styles.aba, ...(abaAtiva === "punicoes" ? styles.abaAtiva : {}) }}>🚨 Punições</button>
        </div>

        {/* ── ABA JOGOS ── */}
        {abaAtiva === "jogos" && (
          <>
            <div style={styles.card}>
              <label style={styles.label}>Rodada</label>
              <div style={styles.rodadasRow}>
                {rodadas.map((r) => (
                  <button key={r.id} onClick={() => setRodadaSelecionada(r)}
                    style={{ ...styles.btnRodada, ...(rodadaSelecionada?.id === r.id ? styles.btnRodadaAtivo : {}) }}>
                    {r.tipo === "qualify" ? "Qualify" : `R${r.numero}`}
                    <span style={styles.rodadaTipo}>{r.tipo === "especial" ? "⭐" : r.tipo === "qualify" ? "🎲" : ""}</span>
                    <span style={styles.rodadaData}>{new Date(r.data + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}</span>
                    <span style={{ fontSize: 9, color: r.status === "finalizada" ? "#5a8a6a" : r.status === "ativa" ? "#c9a227" : "#7fb89a" }}>{r.status}</span>
                  </button>
                ))}
              </div>
              {rodadaSelecionada && (
                <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    type="text"
                    value={localEdit}
                    onChange={(e) => setLocalEdit(e.target.value)}
                    placeholder="Local padrão (Lake Beach Sports, Londrina)"
                    style={{ ...styles.select, flex: 1, cursor: "text" }}
                  />
                  <button onClick={salvarLocalRodada} disabled={salvandoLocal} style={{ ...styles.btnSalvar, flex: "0 0 auto", padding: "8px 14px", fontSize: 13 }}>
                    {salvandoLocal ? "..." : "📍 Salvar"}
                  </button>
                </div>
              )}
              {rodadaSelecionada && rodadaSelecionada.status !== "finalizada" && (
                <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button onClick={marcarRodadaNaoRealizada} disabled={processandoRodada} style={{
                    flex: 1, minWidth: 160, background: "rgba(201,162,39,0.12)", border: "1px solid rgba(201,162,39,0.4)",
                    color: "#c9a227", borderRadius: 8, padding: "8px 10px", cursor: "pointer", fontSize: 12, fontWeight: 700,
                  }}>
                    🌧️ Rodada não realizada
                  </button>
                  <button onClick={cancelarSorteio} disabled={processandoRodada} style={{
                    flex: 1, minWidth: 160, background: "rgba(231,76,60,0.12)", border: "1px solid rgba(231,76,60,0.4)",
                    color: "#e74c3c", borderRadius: 8, padding: "8px 10px", cursor: "pointer", fontSize: 12, fontWeight: 700,
                  }}>
                    ✖️ Cancelar sorteio
                  </button>
                </div>
              )}
            </div>

            {/* ── ENCERRAR TEMPORADA ── */}
            <div style={{ ...styles.card, borderColor: "rgba(231,76,60,0.3)" }}>
              <div {...acessivelClique(() => setVerEncerrarTemporada(v => !v))} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer" }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "#e74c3c" }}>🏁 Encerrar Temporada e Iniciar Nova Liga</span>
                <span style={{ fontSize: 12, color: "rgba(255,255,255,0.4)" }}>{verEncerrarTemporada ? "▾ ocultar" : "▸ abrir"}</span>
              </div>
              {verEncerrarTemporada && (
                <div style={{ marginTop: 14 }}>
                  <p style={styles.infoText}>
                    Arquiva a classificação atual em "Histórico de Temporadas" (visível no Perfil de cada jogador) e cria a Rodada 1
                    de uma liga nova. Nada é apagado — rodadas, jogos e resultados da liga atual continuam acessíveis no histórico total.
                  </p>
                  <label style={styles.label}>Nome da nova liga</label>
                  <input value={novaLigaNome} onChange={e => setNovaLigaNome(e.target.value)}
                    placeholder='Ex: "Torneio de Verão 2027"' style={{ ...styles.select, width: "100%", boxSizing: "border-box" }} />
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
                    <input type="checkbox" id="resetarChave" checked={resetarChaveNovaLiga} onChange={e => setResetarChaveNovaLiga(e.target.checked)} />
                    <label htmlFor="resetarChave" style={{ fontSize: 13, color: "#e8f5e9", cursor: "pointer" }}>
                      Resetar todos os jogadores para a chave Prata na liga nova
                    </label>
                  </div>
                  {!confirmandoEncerramento ? (
                    <button onClick={() => setConfirmandoEncerramento(true)} disabled={!novaLigaNome.trim()} style={{ ...styles.btnSalvar, background: "#e74c3c", marginTop: 14, opacity: !novaLigaNome.trim() ? 0.5 : 1 }}>
                      Encerrar Temporada
                    </button>
                  ) : (
                    <div style={{ marginTop: 14, background: "rgba(231,76,60,0.1)", border: "1px solid rgba(231,76,60,0.4)", borderRadius: 10, padding: 14 }}>
                      <p style={{ fontSize: 13, color: "#e8f5e9", marginBottom: 12 }}>
                        Confirma encerrar a liga atual e começar "{novaLigaNome.trim()}"? Essa ação não pode ser desfeita pelo app.
                      </p>
                      <div style={styles.botoesForm}>
                        <button onClick={encerrarTemporada} disabled={encerrandoTemporada} style={{ ...styles.btnSalvar, background: "#e74c3c" }}>
                          {encerrandoTemporada ? "Processando..." : "✅ Sim, encerrar"}
                        </button>
                        <button onClick={() => setConfirmandoEncerramento(false)} disabled={encerrandoTemporada} style={styles.btnCancelar}>Cancelar</button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {rodadaSelecionada?.tipo === "qualify" ? (
              <div style={{ ...styles.card, textAlign: "center", padding: "10px 14px" }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: ouro }}>🎲 Qualify — chave única ({jogos.length} jogos)</span>
              </div>
            ) : (
              <div style={styles.chaveRow}>
                {rodadaSelecionada?.tipo === "especial" ? (<>
                  <button onClick={() => setChaveAtiva("time_a")} style={{ ...styles.btnChave, ...(chaveAtiva === "time_a" ? styles.btnOuroAtivo : styles.btnChaveInativo) }}>🔴 Time A</button>
                  <button onClick={() => setChaveAtiva("time_b")} style={{ ...styles.btnChave, ...(chaveAtiva === "time_b" ? styles.btnPrataAtivo : styles.btnChaveInativo) }}>🔵 Time B</button>
                </>) : (<>
                  <button onClick={() => setChaveAtiva("ouro")} style={{ ...styles.btnChave, ...(chaveAtiva === "ouro" ? styles.btnOuroAtivo : styles.btnChaveInativo) }}>🥇 Chave Ouro</button>
                  <button onClick={() => setChaveAtiva("prata")} style={{ ...styles.btnChave, ...(chaveAtiva === "prata" ? styles.btnPrataAtivo : styles.btnChaveInativo) }}>🥈 Chave Prata</button>
                </>)}
              </div>
            )}

            {rodadaSelecionada?.tipo === "especial" && (
              <div style={styles.card}>
                <h2 style={styles.cardTitulo}>👥 Configuração dos Times</h2>
                <p style={styles.infoText}>Selecione quais jogadores pertencem a cada time.</p>
                {["time_a", "time_b"].map(time => {
                  const cor = time === "time_a" ? "#e74c3c" : "#3498db";
                  const label = time === "time_a" ? "🔴 Time A" : "🔵 Time B";
                  const isAtivo = chaveAtiva === time;
                  if (!isAtivo) return null;
                  const confirmadosNaoAlocados = jogadores
                    .filter(j => j.nome && !timesEspecial.time_a.includes(j.nome) && !timesEspecial.time_b.includes(j.nome))
                    .map(j => j.nome)
                    .sort();
                  return (
                    <div key={time}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: cor, marginBottom: 10, textTransform: "uppercase", letterSpacing: 1 }}>
                        {label} — {timesEspecial[time].length} jogadores
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                        {timesEspecial[time].map(nome => (
                          <div key={nome} style={{ display: "flex", alignItems: "center", gap: 4, padding: "5px 10px", background: cor + "22", borderRadius: 20, border: "1px solid " + cor + "55" }}>
                            <span style={{ fontSize: 13, color: "#e8f5e9" }}>{nome}</span>
                            <button onClick={async () => {
                              const jog = jogadores.find(j => j.nome === nome);
                              if (jog) await supabase.from("confirmacoes").update({ time: null }).eq("jogador_id", jog.id).eq("rodada_id", rodadaSelecionada.id);
                              setTimesEspecial(prev => ({ ...prev, [time]: prev[time].filter(n => n !== nome) }));
                            }} style={{ background: "transparent", border: "none", color: cor, cursor: "pointer", fontSize: 13, padding: 0, lineHeight: 1 }}>✕</button>
                          </div>
                        ))}
                        {timesEspecial[time].length === 0 && (
                          <span style={{ fontSize: 12, color: "rgba(255,255,255,0.3)", fontStyle: "italic" }}>Nenhum jogador adicionado</span>
                        )}
                      </div>
                      <select
                        onChange={async e => {
                          const nome = e.target.value;
                          if (!nome) return;
                          const jog = jogadores.find(j => j.nome === nome);
                          if (jog) {
                            const { error } = await supabase.from("confirmacoes").update({ time }).eq("jogador_id", jog.id).eq("rodada_id", rodadaSelecionada.id);
                            if (error) console.error("Erro ao salvar time:", error);
                          }
                          setTimesEspecial(prev => ({ ...prev, [time]: [...prev[time], nome] }));
                          e.target.value = "";
                        }}
                        style={{ width: "100%", background: "#0f2d1e", border: "1px solid " + cor + "66", borderRadius: 8, padding: "8px 10px", color: "#e8f5e9", fontSize: 13, marginTop: 4 }}>
                        <option value="">+ Adicionar jogador ao {label}</option>
                        {confirmadosNaoAlocados.map(n => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                  );
                })}
              </div>
            )}

            <div style={styles.card}>
              <h2 style={styles.cardTitulo}>🎲 Sorteio Manual {rodadaSelecionada && <span style={styles.badgeRodada}>{nomeRodada(rodadaSelecionada)} — {chaveAtiva}</span>}</h2>
              <p style={styles.infoText}>Use apenas para sorteios pontuais. Para fechar a rodada use o botão acima.</p>
              {rodadaSelecionada?.tipo !== "especial" && (
                <button onClick={gerarSorteioLocal} style={styles.btnSortear}>🎲 Gerar Sorteio Manual</button>
              )}
              {rodadaSelecionada?.tipo === "especial" && jogos.filter(j => j.chave === "especial").length > 0 && (() => {
                const jogosEsp = jogos.filter(j => j.chave === "especial")
                const gruposMap = {}
                jogosEsp.forEach(j => { const r = j.rodada_interna || 1; if (!gruposMap[r]) gruposMap[r] = []; gruposMap[r].push(j) })
                const grupos = Object.keys(gruposMap).map(Number).sort((a,b) => a-b)
                return grupos.map(gi => {
                  const usadosNaRodada = new Set()
                  gruposMap[gi].forEach(j => { [j.dupla_a_1,j.dupla_a_2,j.dupla_b_1,j.dupla_b_2].filter(Boolean).forEach(n => usadosNaRodada.add(n)) })
                  const renderSelect = (j, campo, time) => {
                    const valor = j[campo] || ""
                    const disponiveis = (timesEspecial[time] || []).filter(n => !usadosNaRodada.has(n) || n === valor)
                    return (
                      <select key={j.id + campo} value={valor}
                        onChange={async e => { await salvarSlot(j.id, campo, e.target.value) }}
                        style={{ background: "#0d2b1a", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 6, color: valor ? "#e8f5e9" : "rgba(255,255,255,0.3)", fontSize: 11, padding: "4px 6px", width: "100%" }}>
                        <option value="">selecionar</option>
                        {disponiveis.map(n => <option key={n} value={n}>{n}</option>)}
                      </select>
                    )
                  }
                  return (
                    <div key={gi} style={{ marginBottom: 16 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", color: "rgba(255,255,255,0.3)", marginBottom: 8 }}>Rodada {gi}</div>
                      {gruposMap[gi].map((j) => (
                        <div key={j.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 0", borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 9, color: "#e74c3c", marginBottom: 3, fontWeight: 700 }}>TIME A</div>
                            {renderSelect(j, "dupla_a_1", "time_a")}
                            <div style={{ marginTop: 3 }}>{renderSelect(j, "dupla_a_2", "time_a")}</div>
                          </div>
                          <div style={{ color: "rgba(255,255,255,0.3)", fontSize: 14, fontWeight: 700, padding: "0 4px" }}>x</div>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 9, color: "#3498db", marginBottom: 3, fontWeight: 700 }}>TIME B</div>
                            {renderSelect(j, "dupla_b_1", "time_b")}
                            <div style={{ marginTop: 3 }}>{renderSelect(j, "dupla_b_2", "time_b")}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )
                })
              })()}
            </div>
{rodadaSelecionada?.status === "ativa" && (
            <div style={{ marginBottom: 16 }}>
              <button onClick={() => setModalSubst(true)} style={{ ...styles.btnSortear, background: "rgba(231,76,60,0.1)", borderColor: "#e74c3c", color: "#e74c3c" }}>
                🔄 Substituir Jogador
              </button>
            </div>
          )}
            {rodadaSelecionada?.tipo !== "especial" && sorteioPreview && (
              <div style={styles.card}>
                <h2 style={styles.cardTitulo}>👀 Preview do Sorteio</h2>
                {sorteioPreview.map((rj, r) => (
                  <div key={r} style={{ marginBottom: 14 }}>
                    <div style={styles.rodadaJogosHeader}>Rodada {r + 1}</div>
                    {rj.map(([a1, a2, b1, b2], i) => (
                      <div key={i} style={styles.sorteioJogoRow}>
                        <span style={styles.sorteioNomes}>{a1} / {a2}</span>
                        <span style={styles.sorteioVs}>×</span>
                        <span style={styles.sorteioNomes}>{b1} / {b2}</span>
                      </div>
                    ))}
                  </div>
                ))}
                <div style={styles.botoesForm}>
                  <button onClick={salvarSorteio} disabled={salvandoSorteio} style={styles.btnSalvar}>{salvandoSorteio ? "Salvando..." : "✅ Confirmar"}</button>
                  <button onClick={() => { setSorteioPreview(null); setTimeout(gerarSorteioLocal, 100); }} style={styles.btnRegerar}>🔄</button>
                  <button onClick={() => setSorteioPreview(null)} style={styles.btnCancelar}>✕</button>
                </div>
              </div>
            )}

            <div style={styles.card}>
              <h2 style={styles.cardTitulo}>{editandoId ? "✏️ Editando jogo" : "➕ Inserir jogo"}</h2>
  <div style={{ marginBottom: 12 }}>
                <div style={styles.duplaLabel}>Rodada Interna</div>
                <div style={{ display: "flex", gap: 8 }}>
                  {[1, 2, 3, 4].map(n => (
                    <button key={n} onClick={() => setNovoJogo({ ...novoJogo, rodada_interna: n })}
                      style={{ flex: 1, padding: "8px 0", borderRadius: 8, border: "none", cursor: "pointer", fontWeight: 700, fontSize: 14,
                        background: novoJogo.rodada_interna === n ? "#c9a227" : "#1e3d2a",
                        color: novoJogo.rodada_interna === n ? "#0d2b1a" : "#7fb89a" }}>
                      R{n}
                    </button>
                  ))}
                </div>
              </div>            <div style={styles.duplaSection}>
                <div style={styles.duplaLabel}>{rodadaSelecionada?.tipo === "especial" ? "🔴 Time A" : "🎾 Dupla A"}</div>
                <div style={styles.duplaInputs}>
                  {renderSelectJogador({ value: novoJogo.dupla_a_1, onChange: (v) => setNovoJogo({ ...novoJogo, dupla_a_1: v }), placeholder: "Jogador 1", dupla: "a" })}
                  {renderSelectJogador({ value: novoJogo.dupla_a_2, onChange: (v) => setNovoJogo({ ...novoJogo, dupla_a_2: v }), placeholder: "Jogador 2", dupla: "a" })}
                </div>
              </div>
              <div style={styles.placarSection}>
                <input type="number" min="0" max="7" placeholder="0" value={novoJogo.placar_a} onChange={(e) => setNovoJogo({ ...novoJogo, placar_a: e.target.value })} style={styles.placarInput} />
                <span style={styles.placarVs}>×</span>
                <input type="number" min="0" max="7" placeholder="0" value={novoJogo.placar_b} onChange={(e) => setNovoJogo({ ...novoJogo, placar_b: e.target.value })} style={styles.placarInput} />
              {(novoJogo.placar_a === "6" && novoJogo.placar_b === "5") || (novoJogo.placar_a === "5" && novoJogo.placar_b === "6") ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, justifyContent: "center" }}>
                  <span style={{ fontSize: 11, color: "#7fb89a" }}>Tie break:</span>
                  <input type="number" min="0" max="15" placeholder="0" value={novoJogo.tie_a} onChange={(e) => setNovoJogo({ ...novoJogo, tie_a: e.target.value })} style={{ width: 48, textAlign: "center", background: "#0f2d1e", border: "1px solid #c9a227", borderRadius: 8, padding: "4px 0", color: "#c9a227", fontSize: 18, fontFamily: "'Bebas Neue', sans-serif" }} />
                  <span style={{ color: "#5a8a6a", fontSize: 12 }}>x</span>
                  <input type="number" min="0" max="15" placeholder="0" value={novoJogo.tie_b} onChange={(e) => setNovoJogo({ ...novoJogo, tie_b: e.target.value })} style={{ width: 48, textAlign: "center", background: "#0f2d1e", border: "1px solid #c9a227", borderRadius: 8, padding: "4px 0", color: "#c9a227", fontSize: 18, fontFamily: "'Bebas Neue', sans-serif" }} />
                </div>
              ) : null}
              </div>
              <div style={styles.duplaSection}>
                <div style={styles.duplaLabel}>{rodadaSelecionada?.tipo === "especial" ? "🔵 Time B" : "🎾 Dupla B"}</div>
                <div style={styles.duplaInputs}>
                  {renderSelectJogador({ value: novoJogo.dupla_b_1, onChange: (v) => setNovoJogo({ ...novoJogo, dupla_b_1: v }), placeholder: "Jogador 1", dupla: "b" })}
                  {renderSelectJogador({ value: novoJogo.dupla_b_2, onChange: (v) => setNovoJogo({ ...novoJogo, dupla_b_2: v }), placeholder: "Jogador 2", dupla: "b" })}
                </div>
              </div>
              <div style={styles.botoesForm}>
                <button onClick={salvarJogo} disabled={salvando} style={styles.btnSalvar}>{salvando ? "Salvando..." : editandoId ? "💾 Atualizar" : "💾 Salvar"}</button>
                {editandoId && <button onClick={resetForm} style={styles.btnCancelar}>✕ Cancelar</button>}
              </div>
            </div>

            <div style={styles.card}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <h2 style={{ ...styles.cardTitulo, marginBottom: 0 }}>📋 Jogos da rodada <span style={styles.badgeCount}>{jogos.length} jogos</span></h2>
                <div style={{ display: "flex", gap: 6 }}>
                  <button onClick={() => imprimirRodada("ouro")} style={{ background: "rgba(201,162,39,0.15)", border: "1px solid rgba(201,162,39,0.4)", borderRadius: 8, padding: "6px 10px", color: "#c9a227", cursor: "pointer", fontSize: 11, fontWeight: 700 }}>🖨️ Ouro</button>
                  <button onClick={() => imprimirRodada("prata")} style={{ background: "rgba(142,158,171,0.15)", border: "1px solid rgba(142,158,171,0.4)", borderRadius: 8, padding: "6px 10px", color: "#8e9eab", cursor: "pointer", fontSize: 11, fontWeight: 700 }}>🖨️ Prata</button>
                </div>
              </div>
              {loading ? <p style={styles.loadingText}>Carregando...</p>
                : jogos.length === 0 ? <p style={styles.emptyText}>Nenhum jogo inserido ainda.</p>
                : (() => {
                  // Agrupa jogos por rodada_interna
  const gruposMap = {};
  jogos.forEach(j => { const r = j.rodada_interna || 1; if (!gruposMap[r]) gruposMap[r] = []; gruposMap[r].push(j); });
  const gruposOrdenados = Object.keys(gruposMap).map(Number).sort((a,b) => a-b);
  return gruposOrdenados.map((gi) => (
    <div key={gi} style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", color: "rgba(255,255,255,0.3)", marginBottom: 8 }}>
        Rodada {gi}
      </div>
      {gruposMap[gi].map((jogo) => {
                          const temPlacar = jogo.placar_a !== null && jogo.placar_b !== null;
                          const venceuA = temPlacar && jogo.placar_a > jogo.placar_b;
                          const inline = placaresInline[jogo.id] || { a: jogo.placar_a ?? "", b: jogo.placar_b ?? "" };
                          return (
                            <div key={jogo.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 0", borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                              {/* Dupla A */}
                              <div style={{ flex: 1, fontSize: 12 }}>
                                <div style={{ fontWeight: venceuA ? 700 : 400, color: venceuA ? "#f5c518" : "#e8f5e9" }}>{jogo.dupla_a_1}</div>
                                <div style={{ color: "rgba(255,255,255,0.5)" }}>{jogo.dupla_a_2}</div>
                              </div>
                              {/* Placares inline */}
                              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                <input
                                  type="number" min="0" max="7"
                                  value={inline.a}
                                  onChange={e => setPlacaresInline(prev => ({ ...prev, [jogo.id]: { ...inline, a: e.target.value } }))}
                                  onBlur={() => salvarPlacarInline(jogo.id)}
                                  onKeyDown={e => e.key === "Enter" && salvarPlacarInline(jogo.id)}
                                  style={{ width: 40, textAlign: "center", background: venceuA ? "rgba(245,197,24,0.15)" : "rgba(255,255,255,0.07)", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 6, padding: "4px 0", color: venceuA ? "#f5c518" : "#e8f5e9", fontSize: 16, fontFamily: "'Bebas Neue', sans-serif" }}
                                />
                                <span style={{ color: "rgba(255,255,255,0.3)", fontSize: 12 }}>×</span>
                                <input
                                  type="number" min="0" max="7"
                                  value={inline.b}
                                  onChange={e => setPlacaresInline(prev => ({ ...prev, [jogo.id]: { ...inline, b: e.target.value } }))}
                                  onBlur={() => salvarPlacarInline(jogo.id)}
                                  onKeyDown={e => e.key === "Enter" && salvarPlacarInline(jogo.id)}
                                  style={{ width: 40, textAlign: "center", background: !venceuA && temPlacar ? "rgba(245,197,24,0.15)" : "rgba(255,255,255,0.07)", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 6, padding: "4px 0", color: !venceuA && temPlacar ? "#f5c518" : "#e8f5e9", fontSize: 16, fontFamily: "'Bebas Neue', sans-serif" }}
                                />
                              </div>
                              {/* Dupla B */}
                              <div style={{ flex: 1, fontSize: 12, textAlign: "right" }}>
                                <div style={{ fontWeight: !venceuA && temPlacar ? 700 : 400, color: !venceuA && temPlacar ? "#f5c518" : "#e8f5e9" }}>{jogo.dupla_b_1}</div>
                                <div style={{ color: "rgba(255,255,255,0.5)" }}>{jogo.dupla_b_2}</div>
                              </div>
                              {/* Botão excluir */}
                              <button onClick={() => excluirJogo(jogo.id)} style={{ background: "transparent", border: "none", color: "rgba(255,255,255,0.2)", cursor: "pointer", fontSize: 14, padding: "0 4px" }}>🗑️</button>
                            </div>
                          );
                        })}
                      </div>
                    ));
                  })()
              }
            </div>

            {rodadaSelecionada?.tipo === "qualify" ? (
              <div style={styles.card}>
                <h2 style={styles.cardTitulo}>🎲 Definir Ouro/Prata pelo Qualify</h2>
                <p style={styles.infoText}>
                  Processe depois de lançar todos os placares do qualify. Ordena por vitórias + saldo de games,
                  manda os melhores pra Ouro (12 até 28 atletas, 16 com 32) e cria a Rodada 1 de verdade.
                </p>
                <button onClick={processarQualify} disabled={fechandoLista} style={styles.btnCalcular}>
                  {fechandoLista ? "Processando..." : "🎲 Processar Qualify e Criar Rodada 1"}
                </button>
              </div>
            ) : (
              <div style={styles.card}>
                <h2 style={styles.cardTitulo}>🏆 Pontuação da Liga</h2>
                <p style={styles.infoText}>Calcule após inserir todos os placares das duas chaves.</p>
                {rodadaSelecionada?.tipo === "especial" && (
                  <div style={{ background: "#1a3a20", border: "1px solid #c9a227", borderRadius: 8, padding: "8px 12px", marginBottom: 12, fontSize: 13, color: "#c9a227" }}>
                    ⭐ Rodada Especial — formato de times. Time vencedor: 40pts + 3/vitória | Perdedor: 10pts + 3/vitória
                  </div>
                )}
                <button onClick={calcularPontuacao} disabled={calculando} style={styles.btnCalcular}>{calculando ? "Calculando..." : "📊 Calcular Pontuação"}</button>
              </div>
            )}

            {rankingPreview && (
              <div style={styles.card}>
                <h2 style={styles.cardTitulo}>👀 Preview — Confirmar antes de salvar</h2>
                {rodadaSelecionada?.tipo !== "especial" && (
                  <div style={{ background: "#1a3a20", border: "1px solid #2a5a3a", borderRadius: 8, padding: "8px 12px", marginBottom: 12, fontSize: 12, color: "#7fb89a" }}>
                    ↓ Descem: <strong style={{ color: "#e74c3c" }}>{(rankingPreview.ouro || []).slice(-3).map(j => j.nome).join(", ")}</strong>
                    &nbsp;&nbsp;↑ Sobem: <strong style={{ color: "#2ecc71" }}>{(rankingPreview.prata || []).slice(0, 3).map(j => j.nome).join(", ")}</strong>
                  </div>
                )}
                {["ouro", "prata"].map(chave => (
                  <div key={chave} style={{ marginBottom: 16 }}>
                    <div style={{ ...styles.chaveHeader, color: chave === "ouro" ? ouro : prata }}>
                      {rodadaSelecionada?.tipo === "especial" ? "⭐ Resultado Especial" : chave === "ouro" ? "🥇 Chave Ouro" : "🥈 Chave Prata"}
                    </div>
                    {(rankingPreview[chave] || []).map((j, idx) => {
                      const total = (rankingPreview[chave] || []).length;
                      const desce = chave === "ouro" && idx >= total - 3 && rodadaSelecionada?.tipo !== "especial";
                      const sobe = chave === "prata" && idx < 3 && rodadaSelecionada?.tipo !== "especial";
                      const isVencedor = rodadaSelecionada?.tipo === "especial" && j.timeVencedor;
                      return (
                        <div key={j.nome} style={{ ...styles.rankingRow, ...(desce ? { borderLeft: "3px solid #e74c3c" } : sobe ? { borderLeft: "3px solid #2ecc71" } : {}) }}>
                          <span style={styles.rankPos}>{idx + 1}º</span>
                          <span style={styles.rankNome}>{j.nome}</span>
                          <span style={styles.rankVit}>{j.vitorias}V</span>
                          <span style={styles.rankPts}>
                            {j.ptosLiga} pts
                            {rodadaSelecionada?.tipo === "especial" && (
                              <span style={{ fontSize: 10, marginLeft: 4, color: isVencedor ? "#2ecc71" : "#e74c3c" }}>
                                {isVencedor ? "🏆 vencedor" : "perdedor"}
                              </span>
                            )}
                          </span>
                          {desce && <span style={{ fontSize: 11, color: "#e74c3c" }}>↓</span>}
                          {sobe && <span style={{ fontSize: 11, color: "#2ecc71" }}>↑</span>}
                        </div>
                      );
                    })}
                  </div>
                ))}
                <div style={styles.botoesForm}>
                  <button onClick={salvarPontuacao} disabled={calculando} style={styles.btnSalvar}>{calculando ? "Salvando..." : "✅ Confirmar e Salvar"}</button>
                  <button onClick={() => setRankingPreview(null)} style={styles.btnCancelar}>✕ Cancelar</button>
                </div>
              </div>
            )}
          </>
        )}

        {/* ── ABA CONVITES ── */}
        {abaAtiva === "convites" && (
          <div style={styles.card}>
            <h2 style={styles.cardTitulo}>🔗 Gerar Convite</h2>
            <p style={styles.infoText}>Gere um link único válido por 7 dias e envie pelo WhatsApp.</p>
            <button onClick={gerarNovoConvite} disabled={gerandoConvite} style={styles.btnSalvar}>{gerandoConvite ? "Gerando..." : "🔗 Gerar novo link de convite"}</button>
            <div style={{ marginTop: 20 }}>
              <div style={styles.label}>Convites recentes</div>
              {loadingConvites ? <p style={styles.loadingText}>Carregando...</p>
                : convites.length === 0 ? <p style={styles.emptyText}>Nenhum convite gerado.</p>
                : convites.map((c) => {
                    const expirado = new Date(c.expires_at) < new Date();
                    return (
                      <div key={c.id} style={styles.conviteCard}>
                        <div style={{ flex: 1 }}>
                          <div style={{ ...styles.conviteToken, color: c.usado ? "#5a8a6a" : expirado ? "#c0392b" : ouro }}>
                            {c.usado ? "✅ Usado" : expirado ? "⏰ Expirado" : "🟢 Ativo"}
                          </div>
                          <div style={styles.conviteData}>Criado: {new Date(c.created_at).toLocaleDateString("pt-BR")} • Expira: {new Date(c.expires_at).toLocaleDateString("pt-BR")}</div>
                          <div style={styles.conviteLink}>resenha-bt.vercel.app/cadastro?token={c.token.substring(0, 8)}...</div>
                        </div>
                        <div style={styles.jogoAcoes}>
                          {!c.usado && !expirado && <button onClick={() => copiarLink(c.token)} style={styles.btnCopiar}>📋</button>}
                          <button onClick={() => revogarConvite(c.id)} style={styles.btnDel}>🗑️</button>
                        </div>
                      </div>
                    );
                  })}
            </div>
          </div>
        )}

        {/* ── ABA APROVAÇÕES ── */}
        {abaAtiva === "aprovacoes" && (
          <div style={styles.card}>
            <h2 style={styles.cardTitulo}>
              👤 Cadastros Pendentes
              {pendentes.length > 0 && <span style={styles.badgeCount}>{pendentes.length}</span>}
            </h2>
            {loadingPendentes ? <p style={styles.loadingText}>Carregando...</p>
              : pendentes.length === 0 ? (
                <div style={{ textAlign: "center", padding: "20px 0" }}>
                  <div style={{ fontSize: 40, marginBottom: 8 }}>✅</div>
                  <p style={styles.emptyText}>Nenhum cadastro pendente.</p>
                </div>
              ) : pendentes.map((p) => {
                const vinc = vinculacoes[p.id] || {};
                const tipoSelecionado = vinc.tipo || "existente";
                return (
                  <div key={p.id} style={styles.pendenteCard}>
                    <div style={{ flex: 1 }}>
                      <div style={styles.pendenteNome}>{p.nome}</div>
                      <div style={styles.pendenteInfo}>📧 {p.email}</div>
                      {p.whatsapp && <div style={styles.pendenteInfo}>📱 {p.whatsapp}</div>}
                      <div style={styles.pendenteData}>Solicitado: {new Date(p.created_at).toLocaleDateString("pt-BR")}</div>
                      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                        <button onClick={() => setVinculacao(p.id, "tipo", "existente")} style={{ ...styles.btnToggle, ...(tipoSelecionado === "existente" ? styles.btnToggleAtivo : {}) }}>Jogador existente</button>
                        <button onClick={() => setVinculacao(p.id, "tipo", "novo")} style={{ ...styles.btnToggle, ...(tipoSelecionado === "novo" ? styles.btnToggleAtivo : {}) }}>Novo jogador</button>
                      </div>
                      {tipoSelecionado === "existente" && (
                        <div style={{ marginTop: 8 }}>
                          <div style={{ fontSize: 11, color: "#7fb89a", marginBottom: 4, textTransform: "uppercase", letterSpacing: 1 }}>Vincular ao jogador</div>
                          <select value={vinc.jogadorId || ""} onChange={(e) => setVinculacao(p.id, "jogadorId", e.target.value)} style={{ ...styles.select, width: "100%" }}>
                            <option value="">— selecionar jogador —</option>
                            {jogadores.filter(j => !j.user_id).sort((a, b) => a.nome.localeCompare(b.nome)).map(j => (
                              <option key={j.id} value={j.id}>{j.nome} ({j.chave})</option>
                            ))}
                          </select>
                        </div>
                      )}
                      {tipoSelecionado === "novo" && (
                        <div style={{ marginTop: 8 }}>
                          <div style={{ fontSize: 11, color: "#7fb89a", marginBottom: 4, textTransform: "uppercase", letterSpacing: 1 }}>Apelido (nome curto no torneio)</div>
                          <input type="text" placeholder="Ex: Joao V." value={vinc.apelido || ""} onChange={(e) => setVinculacao(p.id, "apelido", e.target.value)} style={{ ...styles.select, width: "100%", boxSizing: "border-box" }} />
                          <div style={{ fontSize: 11, color: "#5a8a6a", marginTop: 4 }}>Entrará na Chave Prata automaticamente</div>
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginLeft: 8 }}>
                      <button onClick={() => aprovarCadastro(p)} disabled={aprovando === p.id} style={styles.btnAprovar}>{aprovando === p.id ? "..." : "✅ Aprovar"}</button>
                      <button onClick={() => rejeitarCadastro(p)} disabled={aprovando === p.id} style={styles.btnRejeitar}>{aprovando === p.id ? "..." : "✕ Rejeitar"}</button>
                    </div>
                  </div>
                );
              })}
          </div>
        )}

        {/* ── ABA ATLETAS ── */}
        {abaAtiva === "atletas" && (
          <div style={styles.card}>
            <h2 style={styles.cardTitulo}>
              👥 Atletas Cadastrados
              <span style={styles.badgeCount}>{atletas.filter(a => a.user_id).length} com acesso</span>
            </h2>
            <div style={{ background: "#0f2d1e", border: `1px solid ${borda}`, borderRadius: 10, padding: 12, marginBottom: 14 }}>
              <span style={styles.label}>➕ Novo atleta (sem acesso ao app)</span>
              <input
                value={novoAtletaNome}
                onChange={(e) => setNovoAtletaNome(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !criandoAtleta) criarAtleta(); }}
                placeholder="Nome do atleta"
                maxLength={60}
                style={{ ...styles.select, width: "100%", boxSizing: "border-box", marginBottom: 10 }}
              />
              <div style={{ ...styles.chaveRow, marginBottom: 10 }}>
                <button onClick={() => setNovoAtletaChave("ouro")} style={{ ...styles.btnChave, ...(novoAtletaChave === "ouro" ? styles.btnOuroAtivo : styles.btnChaveInativo) }}>🥇 Ouro</button>
                <button onClick={() => setNovoAtletaChave("prata")} style={{ ...styles.btnChave, ...(novoAtletaChave === "prata" ? styles.btnPrataAtivo : styles.btnChaveInativo) }}>🥈 Prata</button>
              </div>
              <span style={styles.label}>Colocar na {nomeRodada(rodadas.find(r => r.status === "ativa") || rodadas.find(r => r.status === "proxima")) || "rodada aberta"}</span>
              <div style={{ ...styles.chaveRow, marginBottom: 10 }}>
                {[["nenhuma", "Só criar"], ["confirmado", "Lista principal"], ["espera", "Espera"]].map(([valor, rotulo]) => (
                  <button key={valor} onClick={() => setNovoAtletaLista(valor)} style={{ ...styles.btnChave, fontSize: 13, ...(novoAtletaLista === valor ? styles.btnOuroAtivo : styles.btnChaveInativo) }}>{rotulo}</button>
                ))}
              </div>
              <button onClick={criarAtleta} disabled={criandoAtleta || !novoAtletaNome.trim()} style={{ ...styles.btnSalvar, width: "100%", opacity: criandoAtleta || !novoAtletaNome.trim() ? 0.6 : 1 }}>
                {criandoAtleta ? "Criando..." : novoAtletaLista === "nenhuma" ? "Criar atleta" : "Criar e colocar na rodada"}
              </button>
            </div>
            {loadingAtletas ? <p style={styles.loadingText}>Carregando...</p>
              : atletas.length === 0 ? <p style={styles.emptyText}>Nenhum atleta cadastrado.</p>
              : atletas.map((a) => (
                <div key={a.id} style={{ ...styles.pendenteCard, alignItems: "center" }}>
                  <div style={{ flex: 1 }}>
                    <div style={styles.pendenteNome}>{a.nome}</div>
                    {a.apelido && (
                      <div style={{ fontSize: 12, color: "#7fb89a", marginBottom: 4 }}>{a.apelido}</div>
                    )}
                    <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 4 }}>
                      <span style={{ fontSize: 11, color: a.chave === "ouro" ? ouro : prata, fontWeight: 700, textTransform: "uppercase" }}>
                        {a.chave === "ouro" ? "🥇" : "🥈"} {a.chave}
                      </span>
                      <span style={{ fontSize: 11, color: a.user_id ? "#2ecc71" : "#5a8a6a" }}>
                        {a.user_id ? "✅ Com acesso" : "⭕ Sem acesso"}
                      </span>
                    </div>
                  </div>
                  {a.user_id && (
                    <button onClick={() => revogarAcesso(a)} style={styles.btnRejeitar}>
                      🚫 Revogar
                    </button>
                  )}
                </div>
              ))}
          </div>
        )}
        {/* ── ABA PUNIÇÕES ── */}
        {abaAtiva === "punicoes" && (() => {
          const rodadaRef = rodadaReferenciaPunicao();
          const numeroAtual = rodadaRef?.numero ?? null;
          return (
            <div style={styles.card}>
              <h2 style={styles.cardTitulo}>
                🚨 Punições — Atraso e Falta
                <span style={styles.badgeCount}>{punicoes.filter(p => p.tipo === "suspensao").length} suspensão(ões)</span>
              </h2>
              <p style={{ fontSize: 12, color: "#7fb89a", marginBottom: 12 }}>
                1º atraso: notificação. 2 atrasos acumulados: suspensão de 1 rodada. Falta sem
                aviso/justificativa/substituto: suspensão de 2 rodadas. Ações valem pra rodada
                atual: {rodadaRef ? `${nomeRodada(rodadaRef)} (${rodadaRef.liga})` : "nenhuma rodada ativa/próxima"}.
              </p>
              {loadingPunicoes ? <p style={styles.loadingText}>Carregando...</p>
                : atletas.filter(a => a.ativo !== false).map((a) => {
                  const atrasos = contarAtrasos(a.id, punicoes);
                  const suspensao = numeroAtual != null ? suspensaoAtiva(a.id, numeroAtual, punicoes) : null;
                  const historico = punicoes.filter(p => p.jogador_id === a.id);
                  return (
                    <div key={a.id} style={{ ...styles.pendenteCard, flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <div style={styles.pendenteNome}>{a.nome}</div>
                        {suspensao ? (
                          <span style={{ fontSize: 11, color: "#e74c3c", fontWeight: 700 }}>
                            🚫 suspenso até Rodada {suspensao.rodada_numero + suspensao.quantidade_rodadas}
                          </span>
                        ) : atrasos > 0 ? (
                          <span style={{ fontSize: 11, color: "#f1c40f", fontWeight: 700 }}>⚠️ {atrasos} atraso(s)</span>
                        ) : (
                          <span style={{ fontSize: 11, color: "#5a8a6a" }}>sem punições</span>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button onClick={() => registrarAtraso(a)} disabled={processandoPunicaoId === a.id || !rodadaRef}
                          style={{ ...styles.btnRejeitar, background: "#8a6d1a", opacity: (!rodadaRef || processandoPunicaoId === a.id) ? 0.5 : 1 }}>
                          ⏱️ Registrar atraso
                        </button>
                        <button onClick={() => registrarFalta(a)} disabled={processandoPunicaoId === a.id || !rodadaRef}
                          style={{ ...styles.btnRejeitar, opacity: (!rodadaRef || processandoPunicaoId === a.id) ? 0.5 : 1 }}>
                          🚷 Registrar falta
                        </button>
                      </div>
                      {historico.length > 0 && (
                        <div style={{ fontSize: 11, color: "#7fb89a", display: "flex", flexDirection: "column", gap: 4 }}>
                          {historico.map(p => (
                            <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                              <span>
                                {p.tipo === "suspensao" ? "🚫" : "⚠️"} {p.tipo} — Rodada {p.rodada_numero}
                                {p.motivo ? ` (${p.motivo})` : ""}
                              </span>
                              <button onClick={() => removerPunicao(p)} style={{ background: "transparent", border: "none", color: "#e74c3c", cursor: "pointer", fontSize: 11 }}>
                                🗑️ remover
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          );
        })()}
        {/* Modal de substituição */}
        {modalSubst && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
            <div style={{ background: "#162f20", border: "1px solid #2a5a3a", borderRadius: 12, padding: 24, width: "100%", maxWidth: 420 }}>
              <h3 style={{ color: "#e8f5e9", margin: "0 0 16px", fontSize: 16 }}>🔄 Substituir Jogador</h3>
              <p style={{ fontSize: 12, color: "#7fb89a", marginBottom: 16 }}>
                Se o ausente for da <strong>Ouro</strong>: o 1° da Prata sobe, e o reserva entra na Prata.<br/>
                Se for da <strong>Prata</strong>: o reserva entra direto na Prata.
              </p>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: "#7fb89a", display: "block", marginBottom: 4 }}>Jogador ausente:</label>
                <select value={substAusente} onChange={e => setSubstAusente(e.target.value)} style={styles.select}>
                  <option value="">selecionar</option>
                  {jogadores.filter(j => j.chave === "ouro" || j.chave === "prata").map(j => (
                    <option key={j.id} value={j.nome}>{j.nome} ({j.chave})</option>
                  ))}
                </select>
              </div>
              <div style={{ marginBottom: 20 }}>
                <label style={{ fontSize: 12, color: "#7fb89a", display: "block", marginBottom: 4 }}>Reserva (quem entra):</label>
                <select value={substReserva} onChange={e => setSubstReserva(e.target.value)} style={styles.select}>
                  <option value="">selecionar</option>
                  {jogadores.map(j => (
                    <option key={j.id} value={j.nome}>{j.nome}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <button onClick={() => { setModalSubst(false); setSubstAusente(""); setSubstReserva(""); }}
                  style={{ flex: 1, padding: "10px", background: "transparent", border: "1px solid #2a5a3a", borderRadius: 8, color: "#7fb89a", cursor: "pointer" }}>
                  Cancelar
                </button>
                <button onClick={substituirJogador} disabled={substProcessando || !substAusente || !substReserva}
                  style={{ flex: 1, padding: "10px", background: "#e74c3c", border: "none", borderRadius: 8, color: "#fff", fontWeight: 700, cursor: "pointer", opacity: (!substAusente || !substReserva) ? 0.5 : 1 }}>
                  {substProcessando ? "Processando..." : "Confirmar"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  const ouro = "#c9a227";
  const prata = "#8e9eab";
  const bg = "#0f2d1e";
  const cardBg = "#162f20";
  const borda = "#2a5a3a";
  const verde = "#1a4a2e";

  const styles = {
    container: { minHeight: "100vh", background: bg, padding: "20px 16px 100px", fontFamily: "'Segoe UI', sans-serif", color: "#e8f5e9", maxWidth: 600, margin: "0 auto" },
    header: { display: "flex", alignItems: "center", gap: 12, marginBottom: 20, paddingBottom: 16, borderBottom: `1px solid ${borda}` },
    headerIcon: { fontSize: 32 },
    titulo: { margin: 0, fontSize: 22, fontWeight: 700, color: ouro },
    subtitulo: { margin: 0, fontSize: 13, color: "#7fb89a", marginTop: 2 },
    mensagem: { padding: "10px 16px", borderRadius: 8, marginBottom: 16, fontSize: 14, fontWeight: 600, color: "#fff" },
    cardDestaque: { background: "#1a3020", border: `2px solid ${ouro}`, borderRadius: 12, padding: 16, marginBottom: 16 },
    abas: { display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap" },
    aba: { flex: 1, minWidth: 70, padding: "10px 4px", borderRadius: 10, border: `1px solid ${borda}`, background: "#1e3d2a", color: "#5a8a6a", cursor: "pointer", fontWeight: 600, fontSize: 12 },
    abaAtiva: { background: verde, border: `1px solid ${ouro}`, color: ouro },
    badge: { background: "#c0392b", color: "#fff", borderRadius: 10, padding: "1px 6px", fontSize: 11, marginLeft: 4 },
    card: { background: cardBg, border: `1px solid ${borda}`, borderRadius: 12, padding: 16, marginBottom: 16 },
    cardTitulo: { margin: "0 0 14px", fontSize: 15, fontWeight: 700, color: "#c8e6c9", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
    label: { fontSize: 12, color: "#7fb89a", textTransform: "uppercase", letterSpacing: 1, marginBottom: 8, display: "block" },
    rodadasRow: { display: "flex", gap: 8, flexWrap: "wrap" },
    btnRodada: { background: "transparent", border: `1px solid ${borda}`, borderRadius: 8, color: "#9dbfac", padding: "6px 12px", cursor: "pointer", fontSize: 13, display: "flex", flexDirection: "column", alignItems: "center", gap: 2 },
    btnRodadaAtivo: { background: verde, border: `1px solid ${ouro}`, color: ouro, fontWeight: 700 },
    rodadaData: { fontSize: 10, opacity: 0.7 },
    rodadaTipo: { fontSize: 10 },
    chaveRow: { display: "flex", gap: 10, marginBottom: 16 },
    btnChave: { flex: 1, padding: "10px 0", borderRadius: 10, border: "none", cursor: "pointer", fontWeight: 700, fontSize: 14 },
    btnOuroAtivo: { background: ouro, color: "#0f2d1e" },
    btnPrataAtivo: { background: prata, color: "#0f2d1e" },
    btnChaveInativo: { background: "#1e3d2a", color: "#5a8a6a", border: `1px solid ${borda}` },
    duplaSection: { marginBottom: 10 },
    duplaLabel: { fontSize: 12, color: "#7fb89a", marginBottom: 6, fontWeight: 600 },
    duplaInputs: { display: "flex", gap: 8, flexWrap: "wrap" },
    select: { flex: 1, minWidth: 140, background: "#0f2d1e", border: `1px solid ${borda}`, borderRadius: 8, color: "#e8f5e9", padding: "8px 10px", fontSize: 13, cursor: "pointer" },
    placarSection: { display: "flex", alignItems: "center", justifyContent: "center", gap: 12, margin: "14px 0" },
    placarInput: { width: 64, background: "#0f2d1e", border: `2px solid ${ouro}`, borderRadius: 10, color: ouro, fontSize: 28, fontWeight: 700, textAlign: "center", padding: "6px 0" },
    placarVs: { fontSize: 20, color: "#5a8a6a", fontWeight: 700 },
    botoesForm: { display: "flex", gap: 10, marginTop: 16 },
    btnSalvar: { flex: 1, background: ouro, color: "#0f2d1e", border: "none", borderRadius: 10, padding: "12px 0", fontWeight: 700, fontSize: 15, cursor: "pointer" },
    btnCancelar: { background: "transparent", border: `1px solid #c0392b`, color: "#e74c3c", borderRadius: 10, padding: "12px 16px", fontWeight: 600, fontSize: 14, cursor: "pointer" },
    btnCalcular: { width: "100%", background: "#1a5c3a", border: `1px solid ${ouro}`, color: ouro, borderRadius: 10, padding: "14px 0", fontWeight: 700, fontSize: 15, cursor: "pointer" },
    btnSortear: { width: "100%", background: "#0f3d2a", border: `1px solid #4a9a6a`, color: "#7fd8a0", borderRadius: 10, padding: "14px 0", fontWeight: 700, fontSize: 15, cursor: "pointer" },
    btnFechar: { width: "100%", background: "#3a2000", border: `2px solid ${ouro}`, color: ouro, borderRadius: 10, padding: "14px 0", fontWeight: 700, fontSize: 15, cursor: "pointer" },
    btnRegerar: { background: "#1e3d2a", border: `1px solid ${borda}`, color: "#9dbfac", borderRadius: 10, padding: "12px 16px", fontWeight: 600, fontSize: 14, cursor: "pointer" },
    btnCopiar: { background: "#1a5c3a", border: `1px solid ${borda}`, color: "#7fd8a0", borderRadius: 8, padding: "6px 10px", cursor: "pointer", fontSize: 16 },
    btnAprovar: { background: "#1a5c3a", border: `1px solid #4a9a6a`, color: "#7fd8a0", borderRadius: 8, padding: "8px 14px", fontWeight: 700, fontSize: 13, cursor: "pointer" },
    btnRejeitar: { background: "transparent", border: `1px solid #c0392b`, color: "#e74c3c", borderRadius: 8, padding: "8px 14px", fontWeight: 600, fontSize: 13, cursor: "pointer" },
    btnToggle: { flex: 1, padding: "6px 0", borderRadius: 8, border: `1px solid ${borda}`, background: "#0f2d1e", color: "#5a8a6a", cursor: "pointer", fontSize: 12, fontWeight: 600 },
    btnToggleAtivo: { background: verde, border: `1px solid ${ouro}`, color: ouro },
    loadingText: { color: "#7fb89a", textAlign: "center", padding: 20 },
    emptyText: { color: "#5a8a6a", textAlign: "center", padding: 20, fontSize: 14 },
    infoText: { color: "#7fb89a", fontSize: 13, marginBottom: 12, lineHeight: 1.5 },
    badgeRodada: { background: "#1e3d2a", border: `1px solid ${borda}`, borderRadius: 20, padding: "2px 10px", fontSize: 11, color: "#7fb89a", fontWeight: 400 },
    badgeCount: { background: "#1e3d2a", borderRadius: 20, padding: "2px 10px", fontSize: 11, color: "#7fb89a", fontWeight: 400 },
    jogosList: { display: "flex", flexDirection: "column", gap: 8 },
    jogoCard: { display: "flex", alignItems: "center", gap: 8, background: "#0f2d1e", border: `1px solid ${borda}`, borderRadius: 10, padding: "10px 12px" },
    jogoNumero: { width: 22, height: 22, borderRadius: "50%", background: borda, color: "#7fb89a", fontSize: 11, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontWeight: 700 },
    jogoConteudo: { flex: 1, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
    dupla: { flex: 1, fontSize: 12, color: "#9dbfac", minWidth: 80 },
    vencedor: { color: ouro, fontWeight: 700 },
    placarDisplay: { display: "flex", alignItems: "center", gap: 4, flexShrink: 0 },
    placarVencedor: { fontSize: 16, fontWeight: 700, color: ouro },
    placarPerdedor: { fontSize: 16, fontWeight: 700, color: "#5a8a6a" },
    placarSep: { fontSize: 12, color: "#3a6a4a" },
    semPlacar: { fontSize: 13, color: "#5a8a6a", fontStyle: "italic" },
    jogoAcoes: { display: "flex", gap: 4, flexShrink: 0 },
    btnEdit: { background: "transparent", border: "none", cursor: "pointer", fontSize: 16, padding: "2px 4px" },
    btnDel: { background: "transparent", border: "none", cursor: "pointer", fontSize: 16, padding: "2px 4px" },
    rodadaJogosHeader: { fontSize: 12, color: "#7fb89a", fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 },
    sorteioJogoRow: { display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: `1px solid ${borda}` },
    sorteioNomes: { flex: 1, fontSize: 13, color: "#c8e6c9" },
    sorteioVs: { fontSize: 12, color: "#5a8a6a", fontWeight: 700 },
    chaveHeader: { fontWeight: 700, fontSize: 14, marginBottom: 8 },
    rankingRow: { display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: `1px solid ${borda}`, paddingLeft: 4 },
    rankPos: { width: 24, fontSize: 12, color: "#7fb89a", fontWeight: 700 },
    rankNome: { flex: 1, fontSize: 13, color: "#e8f5e9" },
    rankVit: { fontSize: 12, color: "#7fb89a", width: 28 },
    rankPts: { fontSize: 13, fontWeight: 700, color: ouro },
    conviteCard: { display: "flex", alignItems: "flex-start", gap: 8, background: "#0f2d1e", border: `1px solid ${borda}`, borderRadius: 10, padding: "10px 12px", marginBottom: 8 },
    conviteToken: { fontSize: 13, fontWeight: 700, marginBottom: 4 },
    conviteData: { fontSize: 11, color: "#5a8a6a", marginBottom: 2 },
    conviteLink: { fontSize: 11, color: "#3a6a4a", fontFamily: "monospace" },
    pendenteCard: { display: "flex", alignItems: "flex-start", gap: 12, background: "#0f2d1e", border: `1px solid ${borda}`, borderRadius: 10, padding: "12px", marginBottom: 8 },
    pendenteNome: { fontSize: 15, fontWeight: 700, color: "#c8e6c9", marginBottom: 4 },
    pendenteInfo: { fontSize: 13, color: "#7fb89a", marginBottom: 2 },
    pendenteData: { fontSize: 11, color: "#5a8a6a", marginTop: 4 },
  };
