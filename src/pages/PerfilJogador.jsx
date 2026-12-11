import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { acessivelClique } from '../lib/a11y'
import { calcularStatsDeJogos, DADOS_H2H_VAZIOS, ehJogador } from '../lib/h2h'
import { buscarLigaAtual, buscarRodadaIdsLigaAtual, buscarStatsJogadorTemporadaAtual, listarLigas } from '../lib/temporada'
import { BADGE_INFO } from '../lib/badges'
import { escaparValorFiltroOr } from '../lib/postgrestFiltro'
import { buscarPunicoesLiga, contarAtrasos, suspensaoAtiva } from '../lib/punicoes'
import SeletorLiga, { HISTORICO_TOTAL } from '../components/SeletorLiga'

const ouro = '#c9a227'
const borda = '#2a5a3a'

export default function PerfilJogador() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [jogador, setJogador] = useState(null)
  const [jogadorAtual, setJogadorAtual] = useState(null)
  const [ligas, setLigas] = useState([]) // mais recente primeiro; ligas[0] = atual
  const [selecao, setSelecao] = useState(null) // nome da liga, ou HISTORICO_TOTAL
  const [modoDescarte, setModoDescarte] = useState(false)
  const [pontosTotal, setPontosTotal] = useState(0)
  const [pontosTotalDescarte, setPontosTotalDescarte] = useState(0)
  const [pontosAtual, setPontosAtual] = useState(0) // pontos da liga selecionada
  const [pontosAtualDescarte, setPontosAtualDescarte] = useState(0)
  const [dadosTotal, setDadosTotal] = useState(DADOS_H2H_VAZIOS)
  const [dadosAtual, setDadosAtual] = useState(DADOS_H2H_VAZIOS) // dados da liga selecionada
  const [jogosComPlacar, setJogosComPlacar] = useState([])
  // Jogos de torneios recreativos (tabela própria, sem pontos de liga). Só entram nas
  // estatísticas de partidas quando o usuário escolhe 'Recreativo' ou 'Liga + Rec.'.
  const [jogosRec, setJogosRec] = useState([])
  const [rodadaIdsSel, setRodadaIdsSel] = useState(null)
  const [origem, setOrigem] = useState('liga') // 'liga' | 'recreativo' | 'tudo'
  const [badges, setBadges] = useState([])
  const [h2hAberto, setH2hAberto] = useState(null)
  const [parceiroAberto, setParceiroAberto] = useState(null)
  const [jogadoresMap, setJogadoresMap] = useState({})
  const [loading, setLoading] = useState(true)
  const [atrasos, setAtrasos] = useState(0)
  const [suspensao, setSuspensao] = useState(null)

  async function carregarPerfil() {
    setLoading(true)

    const { data: { user } } = await supabase.auth.getUser()
    const { data: meJogs } = await supabase.from('jogadores').select('id, nome').eq('user_id', user?.id).limit(1)
    setJogadorAtual(meJogs?.[0] || null)

    const { data: jog } = await supabase.from('jogadores').select('*').eq('id', id).limit(1)
    const jogadorData = jog?.[0]
    if (!jogadorData) { setLoading(false); return }
    setJogador(jogadorData)

    const [{ data: pts }, { data: totalDescarte }, liga, ls] = await Promise.all([
      supabase.from('pontuacao').select('pontos').eq('jogador_id', id),
      supabase.from('classificacao_com_descarte').select('pontos').eq('id', id).limit(1),
      buscarLigaAtual(),
      listarLigas(),
    ])
    setPontosTotal(pts?.reduce((s, p) => s + (p.pontos || 0), 0) || 0)
    setPontosTotalDescarte(totalDescarte?.[0]?.pontos || 0)
    setLigas(ls)
    setSelecao(ls[0] || HISTORICO_TOTAL)

    if (liga) {
      const [punicoesLiga, { data: rodadaAtualData }] = await Promise.all([
        buscarPunicoesLiga(liga),
        supabase.from('rodadas').select('numero').eq('liga', liga).in('status', ['ativa', 'proxima']).order('numero', { ascending: true }).limit(1),
      ])
      const numeroAtual = rodadaAtualData?.[0]?.numero ?? null
      setAtrasos(contarAtrasos(id, punicoesLiga))
      setSuspensao(numeroAtual != null ? suspensaoAtiva(id, numeroAtual, punicoesLiga) : null)
    }

    const { data: bads } = await supabase.from('badges')
      .select('tipo, rodadas(numero)').eq('jogador_id', id).order('created_at', { ascending: false })
    setBadges(bads || [])

    const { data: todosJogs } = await supabase.from('jogadores').select('id, nome')
    const mapa = {}
    for (const j of (todosJogs || [])) mapa[j.nome] = j.id
    setJogadoresMap(mapa)

    const nomeFiltro = escaparValorFiltroOr(jogadorData.nome)
    const { data: jogos } = await supabase.from('jogos').select('*')
      .or(`dupla_a_1.eq.${nomeFiltro},dupla_a_2.eq.${nomeFiltro},dupla_b_1.eq.${nomeFiltro},dupla_b_2.eq.${nomeFiltro},dupla_a_1_id.eq.${id},dupla_a_2_id.eq.${id},dupla_b_1_id.eq.${id},dupla_b_2_id.eq.${id}`)

    const comPlacar = (jogos || []).filter(j => j.placar_a !== null && j.placar_b !== null)
    setDadosTotal(calcularStatsDeJogos(comPlacar, jogadorData.nome, jogadorData.id))
    setJogosComPlacar(comPlacar)

    const { data: recs } = await supabase.from('jogos_recreativos').select('*')
      .or(`dupla_a_1.eq.${nomeFiltro},dupla_a_2.eq.${nomeFiltro},dupla_b_1.eq.${nomeFiltro},dupla_b_2.eq.${nomeFiltro},dupla_a_1_id.eq.${id},dupla_a_2_id.eq.${id},dupla_b_1_id.eq.${id},dupla_b_2_id.eq.${id}`)
    setJogosRec((recs || []).filter(j => j.placar_a !== null && j.placar_b !== null))

    setLoading(false)
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(() => { carregarPerfil() }, [id])

  // Reage à liga selecionada — cobre liga atual ou qualquer liga passada,
  // não só "atual/total" como antes. HISTORICO_TOTAL já é coberto pelos
  // totais calculados uma vez em carregarPerfil acima.
  useEffect(() => {
    if (!selecao || selecao === HISTORICO_TOTAL || !jogador) return
    async function carregarSelecao() {
      const [statsSel, statsSelDescarte, rodadaIdsSel] = await Promise.all([
        buscarStatsJogadorTemporadaAtual(id, { liga: selecao }),
        buscarStatsJogadorTemporadaAtual(id, { comDescarte: true, liga: selecao }),
        buscarRodadaIdsLigaAtual(selecao),
      ])
      setPontosAtual(statsSel.pontos_total)
      setPontosAtualDescarte(statsSelDescarte.pontos_total)
      setRodadaIdsSel(rodadaIdsSel)
      setDadosAtual(calcularStatsDeJogos(jogosComPlacar.filter(j => rodadaIdsSel.has(j.rodada_id)), jogador.nome, jogador.id))
    }
    carregarSelecao()
  }, [selecao, jogador, jogosComPlacar, id])

  if (loading) return <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}><div className="spinner" /></div>
  if (!jogador) return <div><button onClick={() => navigate(-1)} style={btnVoltar}>← Voltar</button><p style={{ color: 'rgba(255,255,255,0.4)', textAlign: 'center', padding: 40 }}>Jogador não encontrado.</p></div>

  const dadosLiga = selecao === HISTORICO_TOTAL ? dadosTotal : dadosAtual
  const jogosLigaSel = selecao === HISTORICO_TOTAL || !rodadaIdsSel ? jogosComPlacar : jogosComPlacar.filter(j => rodadaIdsSel.has(j.rodada_id))
  const dados = origem === 'liga' ? dadosLiga
    : origem === 'recreativo' ? calcularStatsDeJogos(jogosRec, jogador.nome, jogador.id)
    : calcularStatsDeJogos([...jogosLigaSel, ...jogosRec], jogador.nome, jogador.id)
  const { jogos: jogosDetalhados, parceiros, adversarios } = dados
  const pontos = selecao === HISTORICO_TOTAL
    ? (modoDescarte ? pontosTotalDescarte : pontosTotal)
    : (modoDescarte ? pontosAtualDescarte : pontosAtual)

  // H2H com jogador atual
  const nomeAtual = jogadorAtual?.nome
  const nomeJogador = jogador.nome

  const totalJogos = jogosDetalhados.length
  const totalVitorias = jogosDetalhados.filter(j => {
    const estouNoA = ehJogador(j, 'dupla_a_1', jogador.id, nomeJogador) || ehJogador(j, 'dupla_a_2', jogador.id, nomeJogador)
    return estouNoA ? j.placar_a > j.placar_b : j.placar_b > j.placar_a
  }).length
  const totalDerrotas = totalJogos - totalVitorias
  const pctGeral = totalJogos > 0 ? Math.round(totalVitorias / totalJogos * 100) : 0

  // Jogos como adversários
  const jogosH2H = jogosDetalhados.filter(j => {
    if (!nomeAtual) return false
    const euNoA = j.dupla_a_1 === nomeAtual || j.dupla_a_2 === nomeAtual
    const euNoB = j.dupla_b_1 === nomeAtual || j.dupla_b_2 === nomeAtual
    const eleNoA = j.dupla_a_1 === nomeJogador || j.dupla_a_2 === nomeJogador
    const eleNoB = j.dupla_b_1 === nomeJogador || j.dupla_b_2 === nomeJogador
    return (euNoA && eleNoB) || (euNoB && eleNoA)
  })

  // Jogos como parceiros
  const jogosJuntos = jogosDetalhados.filter(j => {
    if (!nomeAtual) return false
    const euNoA = j.dupla_a_1 === nomeAtual || j.dupla_a_2 === nomeAtual
    const euNoB = j.dupla_b_1 === nomeAtual || j.dupla_b_2 === nomeAtual
    const eleNoA = j.dupla_a_1 === nomeJogador || j.dupla_a_2 === nomeJogador
    const eleNoB = j.dupla_b_1 === nomeJogador || j.dupla_b_2 === nomeJogador
    return (euNoA && eleNoA) || (euNoB && eleNoB)
  })

  const h2hStats = { vitorias: 0, derrotas: 0 }
  for (const j of jogosH2H) {
    const estouNoA = j.dupla_a_1 === nomeAtual || j.dupla_a_2 === nomeAtual
    const venci = estouNoA ? j.placar_a > j.placar_b : j.placar_b > j.placar_a
    if (venci) h2hStats.vitorias++; else h2hStats.derrotas++
  }

  const juntosStats = { vitorias: 0, derrotas: 0 }
  for (const j of jogosJuntos) {
    const estouNoA = j.dupla_a_1 === nomeAtual || j.dupla_a_2 === nomeAtual
    const venci = estouNoA ? j.placar_a > j.placar_b : j.placar_b > j.placar_a
    if (venci) juntosStats.vitorias++; else juntosStats.derrotas++
  }

  function Barra({ pct }) {
    return (
      <div style={{ height: 4, background: 'rgba(255,255,255,0.06)', borderRadius: 2, overflow: 'hidden', marginTop: 4 }}>
        <div style={{ height: '100%', width: `${pct}%`, background: pct >= 50 ? '#2d7a45' : '#c0392b', borderRadius: 2 }} />
      </div>
    )
  }

  return (
    <div>
      <button onClick={() => navigate(-1)} style={btnVoltar}>← Voltar</button>

      {/* Header */}
      <div className="card" style={{ marginBottom: 16, background: 'linear-gradient(135deg, #112918, #0d2b1a)', border: '1px solid rgba(245,197,24,0.15)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ width: 72, height: 72, borderRadius: '50%', overflow: 'hidden', flexShrink: 0, border: '2px solid rgba(245,197,24,0.3)', background: 'linear-gradient(135deg, #1a4d2e, #2d7a45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {jogador.foto_url
              ? <img src={jogador.foto_url} alt="foto" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              : <span style={{ fontSize: 28, fontFamily: "'Bebas Neue', sans-serif" }}>{jogador.nome?.charAt(0)?.toUpperCase()}</span>}
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 28, letterSpacing: 2, lineHeight: 1, color: '#fff' }}>{jogador.nome}</div>
            <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {jogador.chave === 'ouro' ? <span className="badge-ouro">Chave Ouro</span> : <span className="badge-prata">Chave Prata</span>}
              {suspensao ? (
                <span style={{ fontSize: 11, fontWeight: 700, color: '#e74c3c', background: 'rgba(192,57,43,0.15)', border: '1px solid rgba(192,57,43,0.4)', borderRadius: 20, padding: '3px 10px' }}>
                  🚫 suspenso até Rodada {suspensao.rodada_numero + suspensao.quantidade_rodadas}
                </span>
              ) : atrasos > 0 ? (
                <span style={{ fontSize: 11, fontWeight: 700, color: '#f1c40f', background: 'rgba(241,196,15,0.12)', border: '1px solid rgba(241,196,15,0.4)', borderRadius: 20, padding: '3px 10px' }}>
                  ⚠️ {atrasos} atraso(s)
                </span>
              ) : null}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 32, color: ouro }}>{origem === 'recreativo' ? '—' : pontos}</div>
            <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', textTransform: 'uppercase', letterSpacing: 1 }}>{origem === 'liga' ? 'pontos' : origem === 'recreativo' ? 'sem pontos de liga' : 'pontos (liga)'}</div>
          </div>
        </div>
      </div>

      {/* Seletor: liga atual, cada liga passada, ou carreira total */}
      <SeletorLiga ligas={ligas} selecao={selecao} onSelecionar={setSelecao} />

      {/* Origem dos jogos — só aparece se o jogador já jogou algum torneio recreativo */}
      {jogosRec.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 1 }}>Jogos considerados</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {[{ key: 'liga', label: '🏆 Liga' }, { key: 'recreativo', label: '🎉 Recreativo' }, { key: 'tudo', label: '➕ Liga + Rec.' }].map(({ key, label }) => (
              <button key={key} onClick={() => setOrigem(key)} style={{
                flex: 1, padding: '7px 0', borderRadius: 8, border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 12,
                background: origem === key ? '#7fb89a' : 'rgba(255,255,255,0.06)',
                color: origem === key ? '#0d2b1a' : 'rgba(255,255,255,0.5)',
              }}>{label}</button>
            ))}
          </div>
          {origem === 'recreativo' && (
            <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.35)', marginTop: 6 }}>Só torneios recreativos. A liga selecionada acima não se aplica.</div>
          )}
        </div>
      )}

      {/* Toggle Descarte */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', padding: '10px 14px', background: 'rgba(255,255,255,0.04)', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.06)' }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: '#e8f5e9' }}>
            {modoDescarte ? '✂️ Com descarte' : '📊 Sem descarte'}
          </div>
          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', marginTop: 2 }}>
            {modoDescarte ? '2 piores resultados descartados' : 'Todos os pontos somados'}
          </div>
        </div>
        <div
          onClick={() => setModoDescarte(!modoDescarte)}
          style={{
            width: 44, height: 24, borderRadius: 12, cursor: 'pointer',
            background: modoDescarte ? '#c9a227' : 'rgba(255,255,255,0.15)',
            position: 'relative', transition: 'background 0.2s',
          }}
        >
          <div style={{
            position: 'absolute', top: 2,
            left: modoDescarte ? 22 : 2,
            width: 20, height: 20, borderRadius: '50%',
            background: '#fff', transition: 'left 0.2s',
          }} />
        </div>
      </div>

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 8, marginBottom: 16 }}>
        {[
          { label: 'Jogos', valor: totalJogos, cor: '#7fb89a' },
          { label: 'Vitórias', valor: totalVitorias, cor: '#2d7a45' },
          { label: 'Derrotas', valor: totalDerrotas, cor: '#c0392b' },
          { label: 'Aproveito.', valor: `${pctGeral}%`, cor: '#f5c518' },
        ].map(({ label, valor, cor }) => (
          <div key={label} className="card" style={{ textAlign: 'center', padding: '12px 8px' }}>
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 24, color: cor, lineHeight: 1 }}>{valor}</div>
            <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase', color: 'rgba(255,255,255,0.4)', marginTop: 4 }}>{label}</div>
          </div>
        ))}
      </div>

      {/* H2H com jogador atual */}
      {nomeAtual && nomeAtual !== nomeJogador && jogosH2H.length > 0 && (
        <div className="card" style={{ marginBottom: 16, border: '1px solid rgba(201,162,39,0.3)', background: 'linear-gradient(135deg, #1a2a1a, #0d2b1a)' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: ouro, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
            ⚔️ Seu H2H com {nomeJogador}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
            <div style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 40, color: '#2ecc71', lineHeight: 1 }}>{h2hStats.vitorias}</div>
              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Suas vitórias</div>
            </div>
            <div style={{ fontSize: 20, color: 'rgba(255,255,255,0.2)' }}>×</div>
            <div style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 40, color: '#e74c3c', lineHeight: 1 }}>{h2hStats.derrotas}</div>
              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Suas derrotas</div>
            </div>
          </div>
          {jogosH2H.map((j, ji) => {
            const estouNoA = j.dupla_a_1 === nomeAtual || j.dupla_a_2 === nomeAtual
            const venci = estouNoA ? j.placar_a > j.placar_b : j.placar_b > j.placar_a
            const meuPlacar = estouNoA ? j.placar_a : j.placar_b
            const advPlacar = estouNoA ? j.placar_b : j.placar_a
            const meuParc = estouNoA
              ? (j.dupla_a_1 === nomeAtual ? j.dupla_a_2 : j.dupla_a_1)
              : (j.dupla_b_1 === nomeAtual ? j.dupla_b_2 : j.dupla_b_1)
            const parcEle = estouNoA
              ? (j.dupla_b_1 === nomeJogador ? j.dupla_b_2 : j.dupla_b_1)
              : (j.dupla_a_1 === nomeJogador ? j.dupla_a_2 : j.dupla_a_1)
            return (
              <div key={ji} style={{ padding: '8px 0', borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 14 }}>{venci ? '✅' : '❌'}</span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 12, color: '#e8f5e9' }}>
                      <span style={{ color: '#2ecc71', fontWeight: 600 }}>{nomeAtual}</span>
                      {meuParc ? <span style={{ color: 'rgba(255,255,255,0.5)' }}> / {meuParc}</span> : null}
                    </div>
                    <div style={{ fontSize: 12, color: '#e8f5e9', marginTop: 2 }}>
                      <span style={{ color: '#e74c3c', fontWeight: 600 }}>{nomeJogador}</span>
                      {parcEle ? <span style={{ color: 'rgba(255,255,255,0.5)' }}> / {parcEle}</span> : null}
                    </div>
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: venci ? '#2ecc71' : '#e74c3c', fontFamily: "'Bebas Neue', sans-serif" }}>
                    {meuPlacar} × {advPlacar}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Jogos juntos */}
      {nomeAtual && nomeAtual !== nomeJogador && jogosJuntos.length > 0 && (
        <div className="card" style={{ marginBottom: 16, border: '1px solid rgba(46,204,113,0.3)', background: 'linear-gradient(135deg, #0d2b1a, #112918)' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#2ecc71', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
            🤝 Jogos juntos com {nomeJogador}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
            <div style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 40, color: '#2ecc71', lineHeight: 1 }}>{juntosStats.vitorias}</div>
              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Vitórias juntos</div>
            </div>
            <div style={{ fontSize: 20, color: 'rgba(255,255,255,0.2)' }}>×</div>
            <div style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 40, color: '#e74c3c', lineHeight: 1 }}>{juntosStats.derrotas}</div>
              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Derrotas juntos</div>
            </div>
          </div>
          {jogosJuntos.map((j, ji) => {
            const estouNoA = j.dupla_a_1 === nomeAtual || j.dupla_a_2 === nomeAtual
            const venci = estouNoA ? j.placar_a > j.placar_b : j.placar_b > j.placar_a
            const meuPlacar = estouNoA ? j.placar_a : j.placar_b
            const advPlacar = estouNoA ? j.placar_b : j.placar_a
            const adv1 = estouNoA ? j.dupla_b_1 : j.dupla_a_1
            const adv2 = estouNoA ? j.dupla_b_2 : j.dupla_a_2
            return (
              <div key={ji} style={{ padding: '8px 0', borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 14 }}>{venci ? '✅' : '❌'}</span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 12, color: '#2ecc71', fontWeight: 600 }}>{nomeAtual} / {nomeJogador}</div>
                    <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>vs {[adv1, adv2].filter(Boolean).join(' / ')}</div>
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: venci ? '#2ecc71' : '#e74c3c', fontFamily: "'Bebas Neue', sans-serif" }}>
                    {meuPlacar} × {advPlacar}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Badges */}
      {badges.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'rgba(255,255,255,0.4)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>🏅 Conquistas</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {badges.map((b, i) => {
              const info = BADGE_INFO[b.tipo] || { emoji: '🏅', label: b.tipo, cor: '#7fb89a' }
              return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '4px 10px', background: info.cor + '15', border: '1px solid ' + info.cor + '40', borderRadius: 20 }}>
                  <span style={{ fontSize: 13 }}>{info.emoji}</span>
                  <span style={{ fontSize: 11, color: info.cor, fontWeight: 700 }}>{info.label}</span>
                  <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)' }}>R{b.rodadas?.numero}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Parceiros */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ fontFamily: "'Barlow Condensed', sans-serif", fontSize: 15, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase', color: 'rgba(255,255,255,0.5)', margin: '0 0 16px' }}>
          🤝 Histórico com Parceiros
        </h3>
        {parceiros.length === 0
          ? <p style={{ color: 'rgba(255,255,255,0.3)', fontSize: 13, textAlign: 'center', padding: 20 }}>Nenhum dado disponível</p>
          : parceiros.map((p, i) => {
            const aberto = parceiroAberto === p.nome
            const jogosParceiro = jogosDetalhados.filter(j => {
              const estouNoA = j.dupla_a_1 === nomeJogador || j.dupla_a_2 === nomeJogador
              const parcs = estouNoA ? [j.dupla_a_1, j.dupla_a_2] : [j.dupla_b_1, j.dupla_b_2]
              return parcs.includes(p.nome) && parcs.includes(nomeJogador)
            })
            return (
              <div key={p.nome} style={{ borderTop: i > 0 ? `1px solid ${borda}` : 'none' }}>
                <div {...acessivelClique(() => setParceiroAberto(aberto ? null : p.nome))} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', cursor: 'pointer' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div onClick={e => { e.stopPropagation(); jogadoresMap[p.nome] && navigate('/jogador/' + jogadoresMap[p.nome]) }}
                      style={{ fontSize: 13, fontWeight: 600, color: jogadoresMap[p.nome] ? ouro : '#e8f5e9', cursor: jogadoresMap[p.nome] ? 'pointer' : 'default' }}>
                      {p.nome}
                    </div>
                    <div style={{ display: 'flex', gap: 8, fontSize: 12 }}>
                      <span style={{ color: '#2d7a45' }}>{p.vitorias}V</span>
                      <span style={{ color: '#c0392b' }}>{p.derrotas}D</span>
                      <span style={{ color: 'rgba(255,255,255,0.4)' }}>{p.jogos}j</span>
                      <span style={{ color: '#f5c518', fontWeight: 700 }}>{p.pct}%</span>
                    </div>
                  </div>
                  <span style={{ color: 'rgba(255,255,255,0.3)', fontSize: 16, transform: aberto ? 'rotate(90deg)' : 'none', transition: '0.2s' }}>›</span>
                </div>
                <Barra pct={p.pct} />
                {aberto && (
                  <div style={{ paddingBottom: 8 }}>
                    {jogosParceiro.map((j, ji) => {
                      const estouNoA = j.dupla_a_1 === nomeJogador || j.dupla_a_2 === nomeJogador
                      const venci = estouNoA ? j.placar_a > j.placar_b : j.placar_b > j.placar_a
                      const meuPlacar = estouNoA ? j.placar_a : j.placar_b
                      const advPlacar = estouNoA ? j.placar_b : j.placar_a
                      const adv1 = estouNoA ? j.dupla_b_1 : j.dupla_a_1
                      const adv2 = estouNoA ? j.dupla_b_2 : j.dupla_a_2
                      return (
                        <div key={ji} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0 5px 12px', borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                          <span style={{ fontSize: 12 }}>{venci ? '✅' : '❌'}</span>
                          <div style={{ flex: 1, fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>vs {[adv1, adv2].filter(Boolean).join(' / ')}</div>
                          <span style={{ fontSize: 13, fontWeight: 700, color: venci ? '#2ecc71' : '#e74c3c', fontFamily: "'Bebas Neue', sans-serif" }}>{meuPlacar} × {advPlacar}</span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
      </div>

      {/* Adversários com H2H expandível */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ fontFamily: "'Barlow Condensed', sans-serif", fontSize: 15, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase', color: 'rgba(255,255,255,0.5)', margin: '0 0 16px' }}>
          ⚔️ Histórico contra Adversários
        </h3>
        {adversarios.length === 0
          ? <p style={{ color: 'rgba(255,255,255,0.3)', fontSize: 13, textAlign: 'center', padding: 20 }}>Nenhum dado disponível</p>
          : adversarios.map((a, i) => {
            const aberto = h2hAberto === a.nome
            const jogosAdv = jogosDetalhados.filter(j => {
              const estouNoA = j.dupla_a_1 === nomeJogador || j.dupla_a_2 === nomeJogador
              const advs = estouNoA ? [j.dupla_b_1, j.dupla_b_2] : [j.dupla_a_1, j.dupla_a_2]
              return advs.includes(a.nome)
            })
            return (
              <div key={a.nome} style={{ borderTop: i > 0 ? `1px solid ${borda}` : 'none' }}>
                <div {...acessivelClique(() => setH2hAberto(aberto ? null : a.nome))} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', cursor: 'pointer' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: aberto ? ouro : 'rgba(255,255,255,0.2)', fontSize: 12 }}>{aberto ? '▾' : '▸'}</span>
                    <div onClick={(e) => { e.stopPropagation(); jogadoresMap[a.nome] && navigate('/jogador/' + jogadoresMap[a.nome]) }}
                      style={{ fontSize: 13, fontWeight: 600, color: aberto ? ouro : '#e8f5e9' }}>{a.nome}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 10, fontSize: 12 }}>
                    <span style={{ color: '#2d7a45' }}>{a.vitorias}V</span>
                    <span style={{ color: '#c0392b' }}>{a.derrotas}D</span>
                    <span style={{ color: '#f5c518', fontWeight: 700 }}>{a.pct}%</span>
                  </div>
                </div>
                <Barra pct={a.pct} />
                {aberto && (
                  <div style={{ marginBottom: 10, background: 'rgba(255,255,255,0.03)', borderRadius: 8, padding: '8px 10px', marginTop: 6 }}>
                    {jogosAdv.map((j, ji) => {
                      const estouNoA = j.dupla_a_1 === nomeJogador || j.dupla_a_2 === nomeJogador
                      const venci = estouNoA ? j.placar_a > j.placar_b : j.placar_b > j.placar_a
                      const meuPlacar = estouNoA ? j.placar_a : j.placar_b
                      const advPlacar = estouNoA ? j.placar_b : j.placar_a
                      const meuParc = estouNoA
                        ? (j.dupla_a_1 === nomeJogador ? j.dupla_a_2 : j.dupla_a_1)
                        : (j.dupla_b_1 === nomeJogador ? j.dupla_b_2 : j.dupla_b_1)
                      return (
                        <div key={ji} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', borderBottom: ji < jogosAdv.length - 1 ? '1px solid rgba(255,255,255,0.04)' : 'none' }}>
                          <span style={{ fontSize: 14 }}>{venci ? '✅' : '❌'}</span>
                          <div style={{ flex: 1, fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>c/ {meuParc || '–'}</div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: venci ? '#2ecc71' : '#e74c3c' }}>{meuPlacar} × {advPlacar}</div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
      </div>
    </div>
  )
}

const btnVoltar = {
  background: 'transparent', border: '1px solid #2a5a3a', color: '#7fb89a',
  borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontSize: 13, marginBottom: 16, display: 'block'
}
