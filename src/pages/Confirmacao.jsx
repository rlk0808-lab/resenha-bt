import { useState, useEffect, useMemo } from "react";
import { supabase } from "../lib/supabase";
import { VAGAS_LISTA_PRINCIPAL, FORMATOS_RODADA } from "../lib/constants";
import { calcularPrazoConfirmacao } from "../lib/prazo";
import { useCountdown, formatarRestante } from "../lib/useCountdown";
import { baixarIcs } from "../lib/calendario";
import { enviarPush, avisarAdminsSaidaLista } from "../lib/notificar";
import { nomeRodada } from "../lib/rodada";
import { buscarPunicoesLiga, suspensaoAtiva } from "../lib/punicoes";

export default function Confirmacao({ session }) {
  const [rodadaAtual, setRodadaAtual] = useState(null);
  const [jogador, setJogador] = useState(null);
  const [confirmacao, setConfirmacao] = useState(null);
  const [listaConfirmados, setListaConfirmados] = useState([]);
  const [listaEspera, setListaEspera] = useState([]);
  const [rankingAnterior, setRankingAnterior] = useState({ ouro: [], prata: [] });
  // Exceção da Rodada 11: ranking da Ouro da rodada normal anterior à de referência (R9),
  // usado quando sobra vaga na Ouro e não há Prata de referência pra subir.
  const [rankingOuroFallback, setRankingOuroFallback] = useState([]);
  const [jogouUltimaRodada, setJogouUltimaRodada] = useState(null);
  const [loading, setLoading] = useState(true);
  const [processando, setProcessando] = useState(false);
  const [mensagem, setMensagem] = useState(null);
  const [confirmandoPendente, setConfirmandoPendente] = useState(false);
  const [confirmacaoSucesso, setConfirmacaoSucesso] = useState(false);
  const [suspensao, setSuspensao] = useState(null);

  const LIMITE_PRINCIPAL = rodadaAtual?.vagas_total || VAGAS_LISTA_PRINCIPAL;
  const formatoAtual = FORMATOS_RODADA.find(f => f.total === LIMITE_PRINCIPAL) || FORMATOS_RODADA[0];
  const ouroAlvo = formatoAtual.ouro;
  const prataAlvo = formatoAtual.prata;

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (session?.user) carregarDados(); }, [session]);

  async function carregarDados() {
    setLoading(true);
    const jog = await carregarJogador();
    await carregarProximaRodada(jog);
    setLoading(false);
  }

  async function carregarJogador() {
    const { data } = await supabase.from("jogadores").select("*").eq("user_id", session.user.id).limit(1);
    const jog = data?.[0] || null;
    setJogador(jog);
    return jog;
  }

  async function carregarProximaRodada(jog) {
    const { data } = await supabase.from("rodadas").select("*")
      .in("status", ["ativa", "proxima"]).order("numero", { ascending: true }).limit(1);
    const rodada = data?.[0] || null;
    if (!rodada) return;
    setRodadaAtual(rodada);

    if (jog) {
      const punicoesLiga = await buscarPunicoesLiga(rodada.liga);
      setSuspensao(suspensaoAtiva(jog.id, rodada.numero, punicoesLiga));
    } else {
      setSuspensao(null);
    }

    // Busca rodadas finalizadas DA MESMA LIGA (senão a 1a rodada de uma liga
    // nova herdaria referências da liga anterior, ou travaria todo mundo na espera)
    const { data: anteriores } = await supabase.from("rodadas").select("*")
      .eq("status", "finalizada").eq("liga", rodada.liga).order("numero", { ascending: false });

    // Rodada de referência = última rodada finalizada (qualquer tipo)
    const ultimaRodada = anteriores?.[0] || null;
    // Última rodada normal finalizada (para prévia de chaves)
    const rodAnt = anteriores?.find(r => r.tipo !== "especial") || anteriores?.[0] || null;

    if (rodAnt) {
      const { data: rank } = await supabase.from("ranking_rodada")
        .select("*, jogadores(id, nome, chave)").eq("rodada_id", rodAnt.id)
        .order("posicao", { ascending: true });
      if (rank) {
        setRankingAnterior({
          ouro: rank.filter(r => r.chave === "ouro"),
          prata: rank.filter(r => r.chave === "prata"),
        });
      }
      // Exceção só da Rodada 11 (ver calcularPrevia e o fechamento de lista no Admin)
      const rodFallback = rodada.numero === 11
        ? anteriores?.find(r => r.tipo === "normal" && r.numero < rodAnt.numero)
        : null;
      if (rodFallback) {
        const { data: rankFb } = await supabase.from("ranking_rodada")
          .select("posicao, jogadores(id, nome, chave)").eq("rodada_id", rodFallback.id).eq("chave", "ouro")
          .order("posicao", { ascending: true });
        setRankingOuroFallback(rankFb || []);
      } else {
        setRankingOuroFallback([]);
      }
    }

    // Verifica se jogador jogou a ÚLTIMA rodada (normal, especial ou qualify)
    if (jog && ultimaRodada) {
      const jogouUltima = await jogouRodada(jog.id, ultimaRodada);
      if (!jogouUltima && ultimaRodada.tipo === "especial") {
        // Não jogou a especial — verifica se jogou a normal anterior
        const rodAntNormal = anteriores?.find(r => r.tipo !== "especial") || null;
        const jogouNormal = rodAntNormal ? await jogouRodada(jog.id, rodAntNormal) : false;
        setJogouUltimaRodada(jogouNormal ? "especial" : false);
      } else {
        setJogouUltimaRodada(jogouUltima);
      }
    } else if (jog && !ultimaRodada) {
      // Nenhuma rodada finalizada nesta liga ainda (1a rodada de uma liga nova
      // ou da liga inteira) — não faz sentido exigir "jogou a última", libera geral.
      setJogouUltimaRodada(true);
    }

    await carregarConfirmacoes(rodada.id, jog);
  }

  // Se jogou a rodada. O Qualify não grava ranking_rodada (não vale ponto,
  // só define chave Ouro/Prata — ver processarQualify em Admin.jsx), então
  // pra ele a participação é checada pelos jogos sorteados. Sem isso, todo
  // mundo que jogou o Qualify aparecia como "não jogou a última rodada" e
  // caía na lista de espera da Rodada 1 (bug relatado).
  async function jogouRodada(jogadorId, rodada) {
    if (!rodada) return false;
    if (rodada.tipo === "qualify") {
      const { data } = await supabase.from("jogos").select("id")
        .eq("rodada_id", rodada.id)
        .or(`dupla_a_1_id.eq.${jogadorId},dupla_a_2_id.eq.${jogadorId},dupla_b_1_id.eq.${jogadorId},dupla_b_2_id.eq.${jogadorId}`)
        .limit(1);
      return !!(data && data.length > 0);
    }
    const { data } = await supabase.from("ranking_rodada").select("id")
      .eq("rodada_id", rodada.id).eq("jogador_id", jogadorId).limit(1);
    return !!(data && data.length > 0);
  }

  async function carregarConfirmacoes(rodadaId, jog) {
    const { data } = await supabase.from("confirmacoes")
      .select("*, jogadores(id, nome, chave)")
      .eq("rodada_id", rodadaId).order("created_at", { ascending: true });
    if (data) {
      setListaConfirmados(data.filter(c => c.status === "confirmado"));
      setListaEspera(data.filter(c => c.status === "espera"));
      const jogadorId = jog?.id;
      if (jogadorId) {
        const minhaConf = data.find(c => c.jogador_id === jogadorId);
        setConfirmacao(minhaConf || null);
      }
    }
  }

  function listaFechada() { return rodadaAtual?.status === "ativa"; }

  function dentroDoPrazoListaPrincipal() {
    if (!rodadaAtual) return false;
    const prazo = calcularPrazoConfirmacao(rodadaAtual);
    return prazo ? new Date() < prazo : false;
  }

  // ─── CÁLCULO DE PRÉVIA ───────────────────────────────────────────────────
  // Regras:
  // - 3 últimos da Ouro descem
  // - 3 primeiros da Prata sobem (em condições normais)
  // - Se jogadores da Ouro faltam: sobem mais da Prata (4º, 5º, 6º...)
  // - A partir do 6º faltante da Ouro: 10º, 11º, 12º se mantêm (não descem)
  // - Celso (e outros que desceram) ficam na Prata até a prévia
  function calcularPrevia(confirmados, rankingAnt, ouroAlvo, fallbackOuro = []) {
    const nomeConfirmados = new Set(confirmados.map(c => c.jogadores?.nome));

    // Sem ranking anterior: usa chave atual do banco
    if (!rankingAnt.ouro.length && !rankingAnt.prata.length) {
      return {
        ouro: confirmados.filter(c => c.jogadores?.chave === "ouro").map(c => ({ nome: c.jogadores?.nome, status: "normal" })),
        prata: confirmados.filter(c => c.jogadores?.chave === "prata").map(c => ({ nome: c.jogadores?.nome, status: "normal" })),
      };
    }

    // Passo 1: identifica quem desce (últimos 3 colocados da Ouro)
    // Ouro de 12+ : descem os 3 últimos. Ouro menor (formato 16 = 8 na Ouro): mantém os
    // (alvo - 3) melhores e descem todos os demais, pra a troca continuar sendo de 3.
    const alvoOuro = ouroAlvo || 12;
    const qtdDescem = alvoOuro < 12 ? Math.max(3, rankingAnt.ouro.length - (alvoOuro - 3)) : 3;
    const ultimosOuro = rankingAnt.ouro.slice(-qtdDescem);
    const ouroDescem = new Set(ultimosOuro.map(r => r.jogadores?.nome));

    // Passo 2: Ouro que FICA (posições 1-9 que confirmaram)
    const ouroFicam = rankingAnt.ouro
      .filter(r => !ouroDescem.has(r.jogadores?.nome) && nomeConfirmados.has(r.jogadores?.nome))
      .map(r => ({ nome: r.jogadores?.nome, status: "normal" }));

    // Passo 3: faltas na Ouro pos 1-9
    const ouroEfetivos = rankingAnt.ouro.filter(r => !ouroDescem.has(r.jogadores?.nome));
    const qtdFaltasEfetivas = ouroEfetivos.filter(r => !nomeConfirmados.has(r.jogadores?.nome)).length;
    // Prata confirmada ordenada por posição
    const prataTodos = rankingAnt.prata
      .filter(r => nomeConfirmados.has(r.jogadores?.nome))
      .sort((a, b) => a.posicao - b.posicao);
    // Passo 4: sobem fixos (pos 1-3 da Prata que confirmaram)
    const prataSobemFixos = prataTodos.filter(r => r.posicao <= 3).map(r => ({ nome: r.jogadores?.nome, status: "subiu" }));
    const vagasFixasNaoPreenchidas = 3 - prataSobemFixos.length;
    // Passo 5: sobem extras (pos 4-6 por falta na Ouro, ou por formato
    // expandido — ex: formato 32 precisa de 16 na Ouro, não 12)
    const expansaoFormato = Math.max(0, (ouroAlvo || 12) - 12);
    const totalVagasExtras = qtdFaltasEfetivas + vagasFixasNaoPreenchidas + expansaoFormato;
    const prataSobemExtras = prataTodos.filter(r => r.posicao >= 4 && r.posicao <= 6)
      .slice(0, totalVagasExtras).map(r => ({ nome: r.jogadores?.nome, status: "subiu" }));
    // Passo 6: vagas restantes → mantém quem ia descer (não posições fixas
    // 10/11/12 — só valem quando a Ouro de referência tem 12 jogadores; numa
    // Ouro de 16, ouroFicam já vai até a posição 13 e usar [10,11,12] fixo
    // duplicava nomes que já estavam em ouroFicam)
    const vagasRestantes = totalVagasExtras - prataSobemExtras.length;
    const ouroMantem = [];
    if (vagasRestantes > 0) {
      let vagasPreenchidas = 0;
      for (const jogPos of ultimosOuro) {
        if (vagasPreenchidas >= vagasRestantes) break;
        if (nomeConfirmados.has(jogPos.jogadores?.nome)) {
          ouroMantem.push({ nome: jogPos.jogadores?.nome, status: "mantido" });
          vagasPreenchidas++;
        }
      }
    }
    // Passo 7: ainda falta → sobe pos 7+ da Prata
    const vagasAindaRestantes = vagasRestantes - ouroMantem.length;
    const prataSobemUltimos = vagasAindaRestantes > 0
      ? prataTodos.filter(r => r.posicao >= 7).slice(0, vagasAindaRestantes).map(r => ({ nome: r.jogadores?.nome, status: "subiu" }))
      : [];
    // Exceção só da Rodada 11: ainda sobrou vaga e não há mais ninguém na Prata de
    // referência (a R10 teve só Ouro) — sobem os melhores da Ouro da R9, do 1º em
    // diante, entre quem confirmou e ainda não está na Ouro (igual ao fechamento no Admin).
    const vagasFallback = vagasAindaRestantes - prataSobemUltimos.length;
    const jaNaOuro = new Set([...ouroFicam, ...prataSobemFixos, ...prataSobemExtras, ...ouroMantem, ...prataSobemUltimos].map(j => j.nome));
    const fallbackSobem = vagasFallback > 0
      ? fallbackOuro.map(r => r.jogadores?.nome)
          .filter(nome => nome && nomeConfirmados.has(nome) && !jaNaOuro.has(nome))
          .slice(0, vagasFallback).map(nome => ({ nome, status: "subiu" }))
      : [];
    const prataSobem = [...prataSobemFixos, ...prataSobemExtras, ...prataSobemUltimos, ...fallbackSobem];

    // Passo 6: monta Ouro final
    const ouroFinal = [...ouroFicam, ...prataSobemFixos, ...prataSobemExtras, ...ouroMantem, ...prataSobemUltimos, ...fallbackSobem].slice(0, ouroAlvo || 12);
    const nomesOuro = new Set(ouroFinal.map(j => j.nome));

    // Passo 7: monta Prata final
    // Inclui: Prata que não subiu + quem desceu da Ouro + estreantes
    // USA Set para garantir que NINGUÉM aparece duas vezes
    const nomesUsados = new Set(nomesOuro);

    const prataFinal = [];

    // Prata que não subiu
    prataTodos.slice(prataSobem.length).forEach(r => {
      const nome = r.jogadores?.nome;
      if (!nomesUsados.has(nome)) { prataFinal.push({ nome, status: "normal" }); nomesUsados.add(nome); }
    });

    // Quem desceu da Ouro
    ouroDescem.forEach(nome => {
      if (nomeConfirmados.has(nome) && !nomesUsados.has(nome)) {
        prataFinal.push({ nome, status: "desceu" }); nomesUsados.add(nome);
      }
    });

    // Estreantes / retornantes (confirmados que não aparecem em nenhum ranking)
    confirmados.forEach(c => {
      const nome = c.jogadores?.nome;
      if (!nomesUsados.has(nome)) { prataFinal.push({ nome, status: "normal" }); nomesUsados.add(nome); }
    });

    return { ouro: ouroFinal, prata: prataFinal };
  }

  const previaChaves = useMemo(() => {
    if (listaConfirmados.length > 0 || rankingAnterior.ouro.length > 0) {
      return calcularPrevia(listaConfirmados, rankingAnterior, ouroAlvo, rankingOuroFallback);
    }
    return { ouro: [], prata: [] };
  }, [listaConfirmados, rankingAnterior, ouroAlvo, rankingOuroFallback]);

  const restantePrazo = useCountdown(calcularPrazoConfirmacao(rodadaAtual));

  function statusConfirmacao() {
    if (!confirmacao) return null;
    if (confirmacao.status === "confirmado") {
      const pos = listaConfirmados.findIndex(c => c.id === confirmacao.id) + 1;
      return { tipo: "confirmado", pos };
    }
    if (confirmacao.status === "espera") {
      const pos = listaEspera.findIndex(c => c.id === confirmacao.id) + 1;
      return { tipo: "espera", pos };
    }
    return null;
  }

  async function confirmarPresenca() {
    if (!jogador || !rodadaAtual) return;
    if (suspensao) { mostrarMensagem(`🚫 Você está suspenso até a Rodada ${suspensao.rodada_numero + suspensao.quantidade_rodadas}.`, "erro"); return; }
    // Lista fechada: ainda permite entrar na espera
    setProcessando(true);

    const { data: existentes } = await supabase.from("confirmacoes").select("*")
      .eq("jogador_id", jogador.id).eq("rodada_id", rodadaAtual.id);
    if (existentes && existentes.length > 0) {
      mostrarMensagem("Você já está confirmado!", "info"); setProcessando(false); return;
    }

    const dentroPrazo = dentroDoPrazoListaPrincipal();

    // REGRA: quem não jogou a última rodada NORMAL → sempre espera
    // Quem jogou apenas a especial (extras) → espera com prioridade
    // Só a checagem de vaga disputada (contagem x limite) precisa ser
    // atômica — isso fica por conta da função `confirmar_presenca` no
    // banco, travada por rodada, pra dois jogadores confirmando ao mesmo
    // tempo não estourarem a última vaga (ver migration
    // 20260816140000_confirma_presenca_atomica.sql).
    const elegivelPrincipal = !listaFechada() && jogouUltimaRodada === true && dentroPrazo;

    const { data: status, error } = await supabase.rpc("confirmar_presenca", {
      p_rodada_id: rodadaAtual.id, p_limite: LIMITE_PRINCIPAL, p_elegivel_principal: elegivelPrincipal,
    });

    if (error) {
      mostrarMensagem("Erro ao confirmar: " + error.message, "erro");
    } else {
      const daRodadaAtual = rodadaAtual.tipo === "qualify" ? "do Qualify" : `da ${nomeRodada(rodadaAtual)}`;
      if (status === "confirmado") {
        mostrarMensagem("✅ Presença confirmada na lista principal!", "sucesso", true);
        setConfirmacaoSucesso(true);
        notificarConfirmacaoPropria(jogador.id, "Presença confirmada! ✅",
          `Você está na lista principal ${daRodadaAtual}. Até lá!`);
      } else if (!jogouUltimaRodada) {
        mostrarMensagem("⏳ Você não jogou a última rodada. Entrou na lista de espera.", "info", true);
        setConfirmacaoSucesso(true);
        notificarConfirmacaoPropria(jogador.id, "Você entrou na lista de espera",
          `${nomeRodada(rodadaAtual)}: como você não jogou a última rodada, entrou na espera. Avisamos se surgir vaga.`);
      } else {
        mostrarMensagem("⏳ Prazo encerrado. Você entrou na lista de espera.", "info", true);
        setConfirmacaoSucesso(true);
        notificarConfirmacaoPropria(jogador.id, "Você entrou na lista de espera",
          `${nomeRodada(rodadaAtual)}: o prazo da lista principal encerrou. Avisamos se surgir vaga.`);
      }
      await carregarConfirmacoes(rodadaAtual.id, jogador);
      setTimeout(() => { document.getElementById('lista-confirmados')?.scrollIntoView({ behavior: 'smooth' }); }, 300);
    }
    setProcessando(false);
  }

  async function notificarConfirmacaoPropria(jogadorId, titulo, corpo) {
    try {
      await enviarPush({ jogadorIds: [jogadorId], title: titulo, body: corpo, url: "/confirmacao" });
    } catch (e) { console.error("Erro ao notificar confirmação:", e); }
  }

  async function cancelarPresenca() {
    if (!confirmacao) return;
    if (!confirm("Deseja cancelar sua confirmação?")) return;
    setProcessando(true);
    // RPC (SECURITY DEFINER): a policy de DELETE/UPDATE de `confirmacoes` é
    // restrita, então o cancelamento passa pelo servidor. Não sobe ninguém da
    // espera — os admins são avisados e decidem (ver migration
    // 20261103120000_cancelar_sem_subida_automatica.sql).
    const { error } = await supabase.rpc("cancelar_confirmacao", { p_confirmacao_id: confirmacao.id });
    if (error) {
      mostrarMensagem("Erro ao cancelar: " + error.message, "erro");
    } else {
      if (confirmacao.status === "confirmado") {
        await avisarAdminsSaidaLista({ rodada: rodadaAtual });
      }
      mostrarMensagem("Confirmação cancelada.", "info");
      setConfirmacao(null);
      await carregarConfirmacoes(rodadaAtual.id, jogador);
    }
    setProcessando(false);
  }

  function mostrarMensagem(texto, tipo = "sucesso", persistente = false) {
    setMensagem({ texto, tipo });
    if (!persistente) setTimeout(() => setMensagem(null), 5000);
  }

  function formatarDataHora(iso) {
    const d = new Date(iso);
    const data = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
    const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
    return `${data} ${hora}`;
  }

  function corStatus(status) {
    if (status === "subiu") return "#2d7a45";
    if (status === "desceu") return "#c0392b";
    if (status === "mantido") return "#e8621a";
    return "#e8f5e9";
  }

  function iconStatus(status) {
    if (status === "subiu") return "↑";
    if (status === "desceu") return "↓";
    if (status === "mantido") return "=";
    return "";
  }

  const status = statusConfirmacao();
  const vagasOuro = Math.max(0, ouroAlvo - previaChaves.ouro.length);
  const vagasPrata = Math.max(0, prataAlvo - previaChaves.prata.length);
  const fechada = listaFechada();
  const dentroPrazo = dentroDoPrazoListaPrincipal();

  if (loading) return <div style={styles.container}><p style={styles.loadingText}>Carregando...</p></div>;

  if (!jogador) return (
    <div style={styles.container}>
      <div style={styles.card}>
        <p style={styles.emptyText}>Seu perfil ainda não está vinculado. Entre em contato com o administrador.</p>
      </div>
    </div>
  );

  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <div style={styles.headerIcon}>📋</div>
        <div>
          <h1 style={styles.titulo}>Confirmação</h1>
          <p style={styles.subtitulo}>Gerencie sua presença na próxima rodada</p>
        </div>
      </div>

      {mensagem && (
        <div style={{ ...styles.mensagem, background: mensagem.tipo === "erro" ? "#c0392b" : mensagem.tipo === "info" ? "#2980b9" : "#27ae60" }}>
          {mensagem.texto}
        </div>
      )}

      {rodadaAtual ? (
        <>
          {/* ── INFO DA RODADA ── */}
          <div style={styles.card}>
            <div style={styles.rodadaInfo}>
              <div>
                <div style={styles.rodadaLabel}>Próxima Rodada</div>
                <div style={styles.rodadaNumero}>{nomeRodada(rodadaAtual)}</div>
                <div style={styles.rodadaData}>
                  📅 {new Date(rodadaAtual.data + "T12:00:00").toLocaleDateString("pt-BR", {
                    weekday: "long", day: "2-digit", month: "long", timeZone: "America/Sao_Paulo"
                  })}
                </div>
                <button onClick={() => baixarIcs(rodadaAtual)} style={{
                  marginTop: 6, background: "transparent", border: "1px solid #2a5a3a", color: "#7fb89a",
                  borderRadius: 8, padding: "4px 10px", cursor: "pointer", fontSize: 11, fontWeight: 600
                }}>
                  📅 Adicionar à agenda
                </button>
              </div>
              <div style={styles.contadorBox}>
                <div style={styles.contadorNum}>{listaConfirmados.length}</div>
                <div style={styles.contadorLabel}>confirmados</div>
                <div style={styles.contadorMax}>de {LIMITE_PRINCIPAL}</div>
              </div>
            </div>

            {fechada ? (
              <div style={{ ...styles.prazoBox, background: "#1a3a20", borderColor: "#2ecc71" }}>
                <span style={styles.prazoIcon}>✅</span>
                <span style={styles.prazoTexto}>Lista encerrada — <strong style={{ color: "#2ecc71" }}>sorteio publicado</strong></span>
              </div>
            ) : dentroPrazo ? (
              <div style={styles.prazoBox}>
                <span style={styles.prazoIcon}>⏰</span>
                <span style={styles.prazoTexto}>
                  Prazo para lista principal: <strong>Quarta-feira às 10h</strong>
                  {restantePrazo && <> · <strong style={{ color: "#c9a227" }}>faltam {formatarRestante(restantePrazo)}</strong></>}
                </span>
              </div>
            ) : (
              <div style={{ ...styles.prazoBox, background: "#3a2000", borderColor: "#c9a227" }}>
                <span style={styles.prazoIcon}>⚠️</span>
                <span style={styles.prazoTexto}>Prazo encerrado — novas confirmações vão para <strong style={{ color: "#c9a227" }}>lista de espera</strong></span>
              </div>
            )}

            {!fechada && jogouUltimaRodada === false && !status && (
              <div style={{ ...styles.prazoBox, background: "#1a2a3a", borderColor: "#4a8ab5", marginTop: 8 }}>
                <span style={styles.prazoIcon}>ℹ️</span>
                <span style={styles.prazoTexto}>Você não jogou a última rodada — sua confirmação irá para a <strong style={{ color: "#4a9ad4" }}>lista de espera</strong></span>
              </div>
            )}
          </div>

          {/* ── MINHA SITUAÇÃO ── */}
          <div style={styles.card}>
            <h2 style={styles.cardTitulo}>Minha situação</h2>
            {suspensao ? (
              <div style={{ ...styles.semConfirmacao, background: "#3a1414", border: "1px solid #e74c3c" }}>
                <div style={styles.semConfirmacaoIcon}>🚫</div>
                <div style={{ ...styles.semConfirmacaoTexto, color: "#e74c3c" }}>
                  Você está suspenso até a Rodada {suspensao.rodada_numero + suspensao.quantidade_rodadas}
                </div>
                {suspensao.motivo && (
                  <div style={{ fontSize: 12, color: "#f1a9a9", marginTop: 4, textAlign: "center" }}>{suspensao.motivo}</div>
                )}
              </div>
            ) : fechada ? (
              <div style={styles.listaEncerrada}>
                <div style={{ fontSize: 32, marginBottom: 8 }}>🔒</div>
                <div style={{ fontSize: 15, color: "#c8e6c9", fontWeight: 700, marginBottom: 4 }}>Lista encerrada</div>
                <div style={{ fontSize: 13, color: "#7fb89a", textAlign: "center" }}>O sorteio foi publicado. Veja os jogos na aba Rodada.</div>
                {status?.tipo === "confirmado" && (
                  <div style={{ marginTop: 12, display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
                    <div style={{ background: "#1a3a20", borderRadius: 8, padding: "8px 16px", fontSize: 13, color: "#2ecc71", fontWeight: 700 }}>✅ Você está confirmado — #{status.pos} na lista</div>
                    <button onClick={cancelarPresenca} disabled={processando} style={styles.btnCancelar}>{processando ? "..." : "Cancelar confirmação"}</button>
                  </div>
                )}
                {status?.tipo === "espera" && (
                  <div style={{ marginTop: 12, display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
                    <div style={{ background: "#3a2000", borderRadius: 8, padding: "8px 16px", fontSize: 13, color: "#c9a227" }}>⏳ Você está na lista de espera — #{status.pos}º</div>
                    <button onClick={cancelarPresenca} disabled={processando} style={styles.btnCancelarEspera}>{processando ? "..." : "Sair da lista de espera"}</button>
                  </div>
                )}
                {!status && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ background: "#1e3d2a", borderRadius: 8, padding: "8px 16px", fontSize: 13, color: "#5a8a6a", marginBottom: 10 }}>Você não confirmou presença para esta rodada.</div>
                    <button onClick={() => setConfirmandoPendente(true)} style={{ ...styles.btnConfirmar, background: "#2980b9" }}>
                      ⏳ Entrar na Lista de Espera
                    </button>
                  </div>
                )}
              </div>
            ) : !status ? (
              <div style={styles.semConfirmacao}>
                <div style={styles.semConfirmacaoIcon}>❓</div>
                <div style={styles.semConfirmacaoTexto}>Você ainda não confirmou presença</div>
                {!dentroPrazo && <div style={{ fontSize: 12, color: "#c9a227", background: "#3a2000", borderRadius: 8, padding: "6px 12px", marginBottom: 4, textAlign: "center" }}>⚠️ Prazo encerrado — você entrará na lista de espera</div>}
                {jogouUltimaRodada === false && dentroPrazo && <div style={{ fontSize: 12, color: "#4a9ad4", background: "#1a2a3a", borderRadius: 8, padding: "6px 12px", marginBottom: 4, textAlign: "center" }}>ℹ️ Você não jogou a última rodada — entrará na lista de espera</div>}
                <button onClick={confirmarPresenca} disabled={processando} style={styles.btnConfirmar}>
                  {processando ? "Processando..." : (!jogouUltimaRodada || !dentroPrazo) ? "⏳ Entrar na Lista de Espera" : "✅ Confirmar Presença"}
                </button>
              </div>
            ) : status.tipo === "confirmado" ? (
              <div style={styles.statusConfirmado}>
                <div style={styles.statusIcon}>✅</div>
                <div style={styles.statusTexto}><strong>Confirmado!</strong> Você está na lista principal</div>
                <div style={styles.statusPos}>#{status.pos} na lista</div>
                <button onClick={cancelarPresenca} disabled={processando} style={styles.btnCancelar}>{processando ? "..." : "Cancelar confirmação"}</button>
              </div>
            ) : (
              <div style={styles.statusEspera}>
                <div style={styles.statusIcon}>⏳</div>
                <div style={styles.statusTexto}><strong>Lista de espera</strong> — Posição #{status.pos}</div>
                <div style={styles.statusInfo}>Você será promovido automaticamente se uma vaga abrir</div>
                <button onClick={cancelarPresenca} disabled={processando} style={styles.btnCancelarEspera}>{processando ? "..." : "Sair da lista de espera"}</button>
              </div>
            )}
          </div>

          {/* ── PRÉVIA DAS CHAVES ── */}
          {!fechada && listaConfirmados.length > 0 && (
            <div style={styles.card}>
              <h2 style={styles.cardTitulo}>
                🔮 Prévia das Chaves
                <span style={{ fontSize: 11, color: "#5a8a6a", fontWeight: 400 }}>atualiza em tempo real</span>
              </h2>
              <p style={{ fontSize: 12, color: "#5a8a6a", marginBottom: 14 }}>↑ subiu &nbsp;↓ desceu &nbsp;= mantido por falta na Ouro</p>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: ouro, marginBottom: 8, textTransform: "uppercase", letterSpacing: 1 }}>🥇 Ouro ({previaChaves.ouro.length}/{ouroAlvo})</div>
                  {previaChaves.ouro.map((j, idx) => (
                    <div key={idx} style={{ display: "flex", alignItems: "center", gap: 4, padding: "4px 0", borderBottom: "1px solid #1e3d2a" }}>
                      <span style={{ fontSize: 10, color: "#5a8a6a", width: 16 }}>{idx + 1}</span>
                      <span style={{ flex: 1, fontSize: 12, color: corStatus(j.status), fontWeight: j.status !== "normal" ? 700 : 400 }}>{j.nome}</span>
                      {j.status !== "normal" && <span style={{ fontSize: 11, color: corStatus(j.status), fontWeight: 700 }}>{iconStatus(j.status)}</span>}
                    </div>
                  ))}
                  {vagasOuro > 0 && Array.from({ length: vagasOuro }).map((_, i) => (
                    <div key={i} style={{ padding: "4px 0", borderBottom: "1px solid #1e3d2a" }}>
                      <span style={{ fontSize: 11, color: "#3a5a4a", fontStyle: "italic" }}>vaga aberta</span>
                    </div>
                  ))}
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: prata, marginBottom: 8, textTransform: "uppercase", letterSpacing: 1 }}>🥈 Prata ({previaChaves.prata.length}/{prataAlvo})</div>
                  {previaChaves.prata.map((j, idx) => (
                    <div key={idx} style={{ display: "flex", alignItems: "center", gap: 4, padding: "4px 0", borderBottom: "1px solid #1e3d2a" }}>
                      <span style={{ fontSize: 10, color: "#5a8a6a", width: 16 }}>{idx + 1}</span>
                      <span style={{ flex: 1, fontSize: 12, color: corStatus(j.status), fontWeight: j.status !== "normal" ? 700 : 400 }}>{j.nome}</span>
                      {j.status !== "normal" && <span style={{ fontSize: 11, color: corStatus(j.status), fontWeight: 700 }}>{iconStatus(j.status)}</span>}
                    </div>
                  ))}
                  {vagasPrata > 0 && Array.from({ length: vagasPrata }).map((_, i) => (
                    <div key={i} style={{ padding: "4px 0", borderBottom: "1px solid #1e3d2a" }}>
                      <span style={{ fontSize: 11, color: "#3a5a4a", fontStyle: "italic" }}>vaga aberta</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ── LISTA PRINCIPAL ── */}
          <div style={styles.card}>
            <h2 style={styles.cardTitulo}>
              ✅ Lista Principal
              <span style={styles.badge}>{listaConfirmados.length}/{LIMITE_PRINCIPAL}</span>
            </h2>
            {listaConfirmados.length === 0 ? (
              <p style={styles.emptyText}>Nenhum jogador confirmado ainda.</p>
            ) : (
              <div style={styles.lista}>
                {listaConfirmados.map((c, idx) => (
                  <div key={c.id} style={{ ...styles.listaItem, ...(c.jogador_id === jogador?.id ? styles.listaItemMeu : {}) }}>
                    <span style={styles.listaPos}>{idx + 1}</span>
                    <span style={styles.listaNome}>{c.jogadores?.nome}</span>
                    <span style={{ ...styles.listaChave, color: c.jogadores?.chave === "ouro" ? ouro : prata }}>{c.jogadores?.chave}</span>
                    <span style={styles.listaHora}>{formatarDataHora(c.created_at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── LISTA DE ESPERA ── */}
          {listaEspera.length > 0 && (
            <div style={styles.card}>
              <h2 style={styles.cardTitulo}>⏳ Lista de Espera <span style={styles.badge}>{listaEspera.length}</span></h2>
              <div style={styles.lista}>
                {listaEspera.map((c, idx) => (
                  <div key={c.id} style={{ ...styles.listaItem, ...(c.jogador_id === jogador?.id ? styles.listaItemMeu : {}) }}>
                    <span style={styles.listaPos}>{idx + 1}º</span>
                    <span style={styles.listaNome}>{c.jogadores?.nome}</span>
                    <span style={styles.listaHora}>{formatarDataHora(c.created_at)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <div style={styles.card}><p style={styles.emptyText}>Nenhuma rodada agendada no momento.</p></div>
      )}

      {/* Modal de confirmação em 2 etapas */}
      {confirmandoPendente && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.8)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div style={{ background: "#162f20", border: "1px solid #2a5a3a", borderRadius: 16, padding: 28, width: "100%", maxWidth: 380, textAlign: "center" }}>
            <div style={{ fontSize: 48, marginBottom: 12 }}>🎾</div>
            <h3 style={{ color: "#e8f5e9", fontSize: 18, marginBottom: 8 }}>Confirmar Presença</h3>
            <p style={{ color: "#7fb89a", fontSize: 14, marginBottom: 4 }}>
              <strong style={{ color: "#c9a227" }}>{jogador?.nome}</strong>
            </p>
            <p style={{ color: "#7fb89a", fontSize: 14, marginBottom: 20 }}>
              {nomeRodada(rodadaAtual)} — {rodadaAtual ? new Date(rodadaAtual.data + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long", timeZone: "America/Sao_Paulo" }) : ""}
            </p>
            {(!jogouUltimaRodada || !dentroPrazo) && (
              <div style={{ background: "#1a2a3a", border: "1px solid #2980b9", borderRadius: 8, padding: "8px 12px", marginBottom: 16, fontSize: 12, color: "#4a9ad4" }}>
                ℹ️ Você entrará na lista de espera
              </div>
            )}
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={() => setConfirmandoPendente(false)} style={{ flex: 1, padding: "12px", background: "transparent", border: "1px solid #2a5a3a", borderRadius: 10, color: "#7fb89a", cursor: "pointer", fontSize: 14 }}>
                Cancelar
              </button>
              <button onClick={async () => { setConfirmandoPendente(false); await confirmarPresenca(); }} disabled={processando} style={{ flex: 1, padding: "12px", background: "#c9a227", border: "none", borderRadius: 10, color: "#0f2d1e", fontWeight: 700, cursor: "pointer", fontSize: 14 }}>
                {processando ? "..." : "✅ Sim, confirmar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tela de sucesso */}
      {confirmacaoSucesso && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.8)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div style={{ background: "#162f20", border: "2px solid #2ecc71", borderRadius: 16, padding: 28, width: "100%", maxWidth: 380, textAlign: "center" }}>
            <div style={{ fontSize: 64, marginBottom: 12 }}>✅</div>
            <h3 style={{ color: "#2ecc71", fontSize: 20, marginBottom: 8 }}>Confirmado!</h3>
            <p style={{ color: "#e8f5e9", fontSize: 15, marginBottom: 4 }}>
              <strong>{jogador?.nome}</strong>
            </p>
            <p style={{ color: "#7fb89a", fontSize: 13, marginBottom: 20 }}>
              {mensagem?.texto}
            </p>
            <button onClick={() => { setConfirmacaoSucesso(false); setMensagem(null); document.getElementById('lista-confirmados')?.scrollIntoView({ behavior: 'smooth' }); }}
              style={{ width: "100%", padding: "12px", background: "#2ecc71", border: "none", borderRadius: 10, color: "#0f2d1e", fontWeight: 700, cursor: "pointer", fontSize: 15 }}>
              Ver meu nome na lista 👇
            </button>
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

const styles = {
  container: { minHeight: "100vh", background: bg, padding: "20px 16px 100px", fontFamily: "'Segoe UI', sans-serif", color: "#e8f5e9", maxWidth: 600, margin: "0 auto" },
  header: { display: "flex", alignItems: "center", gap: 12, marginBottom: 20, paddingBottom: 16, borderBottom: `1px solid ${borda}` },
  headerIcon: { fontSize: 32 },
  titulo: { margin: 0, fontSize: 22, fontWeight: 700, color: ouro },
  subtitulo: { margin: 0, fontSize: 13, color: "#7fb89a", marginTop: 2 },
  mensagem: { padding: "10px 16px", borderRadius: 8, marginBottom: 16, fontSize: 14, fontWeight: 600, color: "#fff" },
  card: { background: cardBg, border: `1px solid ${borda}`, borderRadius: 12, padding: 16, marginBottom: 16 },
  cardTitulo: { margin: "0 0 14px", fontSize: 15, fontWeight: 700, color: "#c8e6c9", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
  badge: { background: "#1e3d2a", borderRadius: 20, padding: "2px 10px", fontSize: 11, color: "#7fb89a", fontWeight: 400 },
  loadingText: { color: "#7fb89a", textAlign: "center", padding: 40 },
  emptyText: { color: "#5a8a6a", textAlign: "center", padding: 20, fontSize: 14 },
  rodadaInfo: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 14 },
  rodadaLabel: { fontSize: 11, color: "#7fb89a", textTransform: "uppercase", letterSpacing: 1 },
  rodadaNumero: { fontSize: 20, fontWeight: 700, color: ouro, marginTop: 4 },
  rodadaData: { fontSize: 13, color: "#9dbfac", marginTop: 4 },
  contadorBox: { textAlign: "center", background: "#0f2d1e", borderRadius: 10, padding: "10px 16px", border: `1px solid ${borda}` },
  contadorNum: { fontSize: 28, fontWeight: 700, color: ouro },
  contadorLabel: { fontSize: 11, color: "#7fb89a" },
  contadorMax: { fontSize: 11, color: "#5a8a6a" },
  prazoBox: { background: "#0f2d1e", borderRadius: 8, padding: "10px 12px", display: "flex", alignItems: "center", gap: 8, border: `1px solid ${borda}` },
  prazoIcon: { fontSize: 16 },
  prazoTexto: { fontSize: 13, color: "#9dbfac" },
  listaEncerrada: { display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "10px 0" },
  semConfirmacao: { display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: "10px 0" },
  semConfirmacaoIcon: { fontSize: 32 },
  semConfirmacaoTexto: { fontSize: 14, color: "#7fb89a", textAlign: "center" },
  statusConfirmado: { display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "10px 0" },
  statusEspera: { display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "10px 0" },
  statusIcon: { fontSize: 32 },
  statusTexto: { fontSize: 15, color: "#c8e6c9", textAlign: "center" },
  statusPos: { fontSize: 13, color: ouro, fontWeight: 700 },
  statusInfo: { fontSize: 12, color: "#7fb89a", textAlign: "center" },
  btnConfirmar: { background: ouro, color: "#0f2d1e", border: "none", borderRadius: 10, padding: "12px 32px", fontWeight: 700, fontSize: 15, cursor: "pointer", width: "100%", marginTop: 4 },
  btnCancelar: { background: "transparent", border: `1px solid #c0392b`, color: "#e74c3c", borderRadius: 8, padding: "8px 20px", fontWeight: 600, fontSize: 13, cursor: "pointer", marginTop: 4 },
  btnCancelarEspera: { background: "transparent", border: `1px solid #5a8a6a`, color: "#7fb89a", borderRadius: 8, padding: "8px 20px", fontWeight: 600, fontSize: 13, cursor: "pointer", marginTop: 4 },
  lista: { display: "flex", flexDirection: "column", gap: 6 },
  listaItem: { display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", background: "#0f2d1e", borderRadius: 8, border: `1px solid ${borda}` },
  listaItemMeu: { border: `1px solid ${ouro}`, background: "#1a3a20" },
  listaPos: { width: 24, fontSize: 12, color: "#7fb89a", fontWeight: 700, textAlign: "center" },
  listaNome: { flex: 1, fontSize: 13, color: "#e8f5e9", fontWeight: 500 },
  listaChave: { fontSize: 11, fontWeight: 600, textTransform: "uppercase" },
  listaHora: { fontSize: 11, color: "#5a8a6a" },
};
