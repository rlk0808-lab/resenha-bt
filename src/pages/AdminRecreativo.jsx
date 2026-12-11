import { useState, useEffect, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { gerarSorteio } from '../lib/sorteio'
import { calcularRankingDia } from '../lib/rankingDia'

// Torneios recreativos (férias, feriados): sorteio no mesmo formato da liga,
// placar lançado jogo a jogo e classificação do dia com a mesma conta de pontos —
// mas NADA disso grava pontuação de liga. Tudo vive em torneios_recreativos /
// jogos_recreativos, tabelas separadas de rodadas/jogos (ver migration
// 20261211120000_torneios_recreativos.sql). Só admin enxerga essa aba.

const TAMANHOS_VALIDOS = [8, 12, 16]
const ouro = '#c9a227'
const borda = '#2a5a3a'
const cardBg = '#162f20'

const s = {
  card: { background: cardBg, border: `1px solid ${borda}`, borderRadius: 12, padding: 16, marginBottom: 16 },
  titulo: { margin: '0 0 12px', fontSize: 15, fontWeight: 700, color: '#c8e6c9' },
  label: { fontSize: 12, color: '#7fb89a', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6, display: 'block' },
  input: { width: '100%', boxSizing: 'border-box', background: '#0f2d1e', border: `1px solid ${borda}`, borderRadius: 8, color: '#e8f5e9', padding: '10px 12px', fontSize: 14, marginBottom: 12 },
  btn: { background: ouro, color: '#0f2d1e', border: 'none', borderRadius: 10, padding: '12px 16px', fontWeight: 700, fontSize: 14, cursor: 'pointer' },
  btnSec: { background: 'transparent', color: '#9dbfac', border: `1px solid ${borda}`, borderRadius: 10, padding: '10px 14px', fontWeight: 600, fontSize: 13, cursor: 'pointer' },
  btnPerigo: { background: 'transparent', color: '#e74c3c', border: '1px solid #c0392b', borderRadius: 10, padding: '10px 14px', fontWeight: 600, fontSize: 13, cursor: 'pointer' },
  chip: (ativo) => ({ flex: 1, padding: '6px 0', borderRadius: 8, border: `1px solid ${ativo ? ouro : borda}`, background: ativo ? '#1a4a2e' : '#0f2d1e', color: ativo ? ouro : '#5a8a6a', cursor: 'pointer', fontSize: 12, fontWeight: 700 }),
  vazio: { color: '#7fb89a', textAlign: 'center', padding: 16, fontSize: 14 },
}

function formatarData(iso) {
  if (!iso) return ''
  const [a, m, d] = iso.split('-')
  return `${d}/${m}/${a}`
}

export default function AdminRecreativo() {
  const [tela, setTela] = useState('lista') // lista | novo | detalhe
  const [torneios, setTorneios] = useState([])
  const [jogadores, setJogadores] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [mensagem, setMensagem] = useState(null)
  const [torneioAtual, setTorneioAtual] = useState(null)

  function aviso(texto, tipo = 'sucesso') {
    setMensagem({ texto, tipo })
    setTimeout(() => setMensagem(null), 5000)
  }

  const [versao, setVersao] = useState(0) // incrementar recarrega a lista de torneios

  useEffect(() => {
    let ativo = true
    supabase.from('torneios_recreativos').select('*')
      .order('data', { ascending: false }).order('created_at', { ascending: false })
      .then(({ data }) => { if (ativo) { setTorneios(data || []); setCarregando(false) } })
    return () => { ativo = false }
  }, [versao])

  useEffect(() => {
    supabase.from('jogadores').select('id, nome').eq('ativo', true).order('nome', { ascending: true })
      .then(({ data }) => setJogadores(data || []))
  }, [])

  return (
    <div>
      {mensagem && (
        <div style={{ padding: '10px 16px', borderRadius: 8, marginBottom: 16, fontSize: 14, fontWeight: 600, color: '#fff', background: mensagem.tipo === 'erro' ? '#c0392b' : '#2d7a45' }}>
          {mensagem.texto}
        </div>
      )}

      {tela === 'lista' && (
        <ListaTorneios
          torneios={torneios}
          carregando={carregando}
          onNovo={() => setTela('novo')}
          onAbrir={(t) => { setTorneioAtual(t); setTela('detalhe') }}
        />
      )}

      {tela === 'novo' && (
        <NovoTorneio
          jogadores={jogadores}
          aviso={aviso}
          onCancelar={() => setTela('lista')}
          onCriado={(t) => { setVersao(v => v + 1); setTorneioAtual(t); setTela('detalhe') }}
        />
      )}

      {tela === 'detalhe' && torneioAtual && (
        <DetalheTorneio
          torneio={torneioAtual}
          jogadores={jogadores}
          aviso={aviso}
          onVoltar={() => { setVersao(v => v + 1); setTela('lista') }}
          onAtualizado={(t) => setTorneioAtual(t)}
        />
      )}
    </div>
  )
}

function ListaTorneios({ torneios, carregando, onNovo, onAbrir }) {
  return (
    <div style={s.card}>
      <h2 style={s.titulo}>🎉 Torneios recreativos</h2>
      <p style={{ fontSize: 13, color: '#7fb89a', marginTop: 0 }}>
        Não valem pontuação de nenhuma liga. Sorteio e classificação do dia seguem o mesmo padrão da liga.
      </p>
      <button style={{ ...s.btn, width: '100%', marginBottom: 14 }} onClick={onNovo}>➕ Criar torneio recreativo</button>
      {carregando ? <p style={s.vazio}>Carregando...</p>
        : torneios.length === 0 ? <p style={s.vazio}>Nenhum torneio criado ainda.</p>
        : torneios.map(t => (
          <div key={t.id} onClick={() => onAbrir(t)} style={{ background: '#0f2d1e', border: `1px solid ${borda}`, borderRadius: 10, padding: 12, marginBottom: 8, cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 700, color: '#e8f5e9' }}>{t.nome}</div>
              <div style={{ fontSize: 12, color: '#7fb89a' }}>{formatarData(t.data)}</div>
            </div>
            <span style={{ fontSize: 11, fontWeight: 700, color: t.status === 'ativo' ? '#2ecc71' : '#8e9eab', textTransform: 'uppercase' }}>
              {t.status === 'ativo' ? 'Em andamento' : 'Finalizado'}
            </span>
          </div>
        ))}
    </div>
  )
}

// Monta as linhas de jogos_recreativos de um torneio a partir do sorteio de cada chave.
function montarJogos(torneioId, grupos, idPorNome) {
  const linhas = []
  for (const [chave, nomes] of Object.entries(grupos)) {
    if (nomes.length === 0) continue
    const sorteio = gerarSorteio(nomes)
    if (!sorteio) return null
    sorteio.forEach((rodada, ri) => rodada.forEach(([a1, a2, b1, b2]) => {
      linhas.push({
        torneio_id: torneioId, chave, rodada_interna: ri + 1,
        dupla_a_1: a1, dupla_a_2: a2, dupla_b_1: b1, dupla_b_2: b2,
        dupla_a_1_id: idPorNome[a1], dupla_a_2_id: idPorNome[a2],
        dupla_b_1_id: idPorNome[b1], dupla_b_2_id: idPorNome[b2],
      })
    }))
  }
  return linhas
}

function NovoTorneio({ jogadores, aviso, onCancelar, onCriado }) {
  const hoje = new Date().toISOString().split('T')[0]
  const [nome, setNome] = useState('')
  const [data, setData] = useState(hoje)
  const [busca, setBusca] = useState('')
  const [escolha, setEscolha] = useState({}) // jogadorId -> 'A' | 'B'
  const [criando, setCriando] = useState(false)

  const nomesPorChave = useMemo(() => {
    const g = { A: [], B: [] }
    for (const j of jogadores) if (escolha[j.id]) g[escolha[j.id]].push(j.nome)
    return g
  }, [escolha, jogadores])

  const problemas = []
  if (!nome.trim()) problemas.push('Informe o nome do torneio.')
  const tamanhos = ['A', 'B'].map(c => nomesPorChave[c].length).filter(n => n > 0)
  if (tamanhos.length === 0) problemas.push('Escolha os atletas (Chave A e/ou B).')
  for (const c of ['A', 'B']) {
    const n = nomesPorChave[c].length
    if (n > 0 && !TAMANHOS_VALIDOS.includes(n)) problemas.push(`Chave ${c} tem ${n} atletas — precisa ter 8, 12 ou 16.`)
  }

  function marcar(id, chave) {
    setEscolha(prev => {
      const novo = { ...prev }
      if (novo[id] === chave) delete novo[id]
      else novo[id] = chave
      return novo
    })
  }

  async function criar() {
    if (problemas.length > 0 || criando) return
    setCriando(true)
    const idPorNome = Object.fromEntries(jogadores.map(j => [j.nome, j.id]))
    const { data: criado, error } = await supabase.from('torneios_recreativos')
      .insert({ nome: nome.trim(), data }).select().single()
    if (error) { aviso('Erro ao criar torneio: ' + error.message, 'erro'); setCriando(false); return }

    const linhas = montarJogos(criado.id, nomesPorChave, idPorNome)
    const { error: erroJogos } = linhas ? await supabase.from('jogos_recreativos').insert(linhas) : { error: { message: 'não foi possível gerar o sorteio' } }
    if (erroJogos) {
      await supabase.from('torneios_recreativos').delete().eq('id', criado.id) // não deixa torneio sem jogos
      aviso('Erro ao salvar o sorteio: ' + erroJogos.message, 'erro')
      setCriando(false)
      return
    }
    aviso(`✅ Torneio "${criado.nome}" criado e sorteado.`)
    setCriando(false)
    onCriado(criado)
  }

  const visiveis = jogadores.filter(j => j.nome.toLowerCase().includes(busca.trim().toLowerCase()))

  return (
    <div style={s.card}>
      <h2 style={s.titulo}>➕ Novo torneio recreativo</h2>
      <span style={s.label}>Nome</span>
      <input style={s.input} value={nome} onChange={e => setNome(e.target.value)} placeholder="Ex: Torneio de Natal" maxLength={60} />
      <span style={s.label}>Data</span>
      <input style={s.input} type="date" value={data} onChange={e => setData(e.target.value)} />

      <span style={s.label}>Atletas · Chave A: {nomesPorChave.A.length} · Chave B: {nomesPorChave.B.length}</span>
      <p style={{ fontSize: 12, color: '#7fb89a', marginTop: 0 }}>Cada chave precisa ter 8, 12 ou 16 atletas. Use só a Chave A se for um grupo único.</p>
      <input style={s.input} value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar atleta..." />
      <div style={{ maxHeight: 340, overflowY: 'auto', marginBottom: 12 }}>
        {visiveis.map(j => (
          <div key={j.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
            <div style={{ flex: 1, fontSize: 14, color: '#e8f5e9' }}>{j.nome}</div>
            <div style={{ display: 'flex', gap: 6, width: 110 }}>
              <button style={s.chip(escolha[j.id] === 'A')} onClick={() => marcar(j.id, 'A')}>A</button>
              <button style={s.chip(escolha[j.id] === 'B')} onClick={() => marcar(j.id, 'B')}>B</button>
            </div>
          </div>
        ))}
      </div>

      {problemas.length > 0 && (
        <div style={{ fontSize: 12, color: '#e8a33d', marginBottom: 12 }}>{problemas.map(p => <div key={p}>⚠️ {p}</div>)}</div>
      )}
      <div style={{ display: 'flex', gap: 10 }}>
        <button style={{ ...s.btn, flex: 1, opacity: problemas.length > 0 || criando ? 0.5 : 1 }} disabled={problemas.length > 0 || criando} onClick={criar}>
          {criando ? 'Criando...' : '🎲 Criar e sortear'}
        </button>
        <button style={s.btnSec} onClick={onCancelar}>Cancelar</button>
      </div>
    </div>
  )
}

function DetalheTorneio({ torneio, jogadores, aviso, onVoltar, onAtualizado }) {
  const [jogos, setJogos] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [chaveAtiva, setChaveAtiva] = useState('A')
  const [edicao, setEdicao] = useState({}) // jogoId -> { a, b } (strings)
  const [salvando, setSalvando] = useState(null)

  const [versao, setVersao] = useState(0) // incrementar recarrega os jogos

  useEffect(() => {
    let ativo = true
    supabase.from('jogos_recreativos').select('*').eq('torneio_id', torneio.id)
      .order('rodada_interna', { ascending: true }).order('created_at', { ascending: true })
      .then(({ data }) => { if (ativo) { setJogos(data || []); setCarregando(false) } })
    return () => { ativo = false }
  }, [torneio.id, versao])

  const chaves = [...new Set(jogos.map(j => j.chave))].sort()
  const chaveVisivel = chaves.includes(chaveAtiva) ? chaveAtiva : chaves[0]
  const jogosChave = jogos.filter(j => j.chave === chaveVisivel)
  const rodadas = [...new Set(jogosChave.map(j => j.rodada_interna))].sort((a, b) => a - b)
  const ranking = calcularRankingDia(jogosChave)
  const temPlacar = jogos.some(j => j.placar_a !== null)

  function valor(jogo, lado) {
    const e = edicao[jogo.id]
    if (e && e[lado] !== undefined) return e[lado]
    const v = { a: jogo.placar_a, b: jogo.placar_b, ta: jogo.tie_a, tb: jogo.tie_b }[lado]
    return v === null || v === undefined ? '' : String(v)
  }
  // Tie-break só existe quando o jogo termina 6x5 / 5x6 (mesmo modelo da liga).
  function precisaTie(jogo) {
    const a = valor(jogo, 'a'), b = valor(jogo, 'b')
    return (a === '6' && b === '5') || (a === '5' && b === '6')
  }
  function digitar(jogo, lado, texto) {
    const limpo = texto.replace(/\D/g, '').slice(0, 2)
    setEdicao(prev => ({ ...prev, [jogo.id]: { ...prev[jogo.id], [lado]: limpo } }))
  }

  async function salvarPlacar(jogo) {
    const a = valor(jogo, 'a'), b = valor(jogo, 'b')
    if ((a === '') !== (b === '')) { aviso('Preencha os dois placares (ou deixe os dois vazios).', 'erro'); return }
    const pa = a === '' ? null : Number(a), pb = b === '' ? null : Number(b)
    if (pa !== null && pa === pb) { aviso('Não pode haver empate no placar.', 'erro'); return }
    let ta = null, tb = null
    if (pa !== null && precisaTie(jogo)) {
      const x = valor(jogo, 'ta'), y = valor(jogo, 'tb')
      if ((x === '') !== (y === '')) { aviso('Preencha os dois lados do tie-break (ou deixe os dois vazios).', 'erro'); return }
      if (x !== '') { ta = Number(x); tb = Number(y) }
    }
    const dados = { placar_a: pa, placar_b: pb, tie_a: ta, tie_b: tb }
    setSalvando(jogo.id)
    const { error } = await supabase.from('jogos_recreativos').update(dados).eq('id', jogo.id)
    setSalvando(null)
    if (error) { aviso('Erro ao salvar placar: ' + error.message, 'erro'); return }
    setEdicao(prev => { const n = { ...prev }; delete n[jogo.id]; return n })
    setJogos(prev => prev.map(j => j.id === jogo.id ? { ...j, ...dados } : j))
  }

  async function alternarStatus() {
    const novo = torneio.status === 'ativo' ? 'finalizado' : 'ativo'
    const { error } = await supabase.from('torneios_recreativos').update({ status: novo }).eq('id', torneio.id)
    if (error) { aviso('Erro: ' + error.message, 'erro'); return }
    onAtualizado({ ...torneio, status: novo })
    aviso(novo === 'finalizado' ? '✅ Torneio finalizado.' : 'Torneio reaberto.')
  }

  async function refazerSorteio() {
    if (temPlacar) { aviso('Já existem placares lançados — não dá para refazer o sorteio.', 'erro'); return }
    if (!confirm('Refazer o sorteio com os mesmos atletas? Os jogos atuais serão apagados.')) return
    const grupos = {}
    for (const j of jogos) {
      const nomes = grupos[j.chave] || (grupos[j.chave] = new Set())
      ;[j.dupla_a_1, j.dupla_a_2, j.dupla_b_1, j.dupla_b_2].forEach(n => nomes.add(n))
    }
    const idPorNome = Object.fromEntries(jogadores.map(j => [j.nome, j.id]))
    const linhas = montarJogos(torneio.id, Object.fromEntries(Object.entries(grupos).map(([c, set]) => [c, [...set]])), idPorNome)
    if (!linhas) { aviso('Não foi possível gerar o sorteio.', 'erro'); return }
    const { error: e1 } = await supabase.from('jogos_recreativos').delete().eq('torneio_id', torneio.id)
    if (e1) { aviso('Erro ao apagar jogos: ' + e1.message, 'erro'); return }
    const { error: e2 } = await supabase.from('jogos_recreativos').insert(linhas)
    if (e2) { aviso('Erro ao salvar o novo sorteio: ' + e2.message, 'erro'); return }
    aviso('🔄 Sorteio refeito.')
    setVersao(v => v + 1)
  }

  async function excluir() {
    if (!confirm(`Excluir o torneio "${torneio.nome}" e todos os jogos dele? Isso não pode ser desfeito.`)) return
    const { error } = await supabase.from('torneios_recreativos').delete().eq('id', torneio.id)
    if (error) { aviso('Erro ao excluir: ' + error.message, 'erro'); return }
    aviso('Torneio excluído.')
    onVoltar()
  }

  return (
    <div>
      <div style={s.card}>
        <button style={{ ...s.btnSec, marginBottom: 12 }} onClick={onVoltar}>← Voltar</button>
        <h2 style={{ ...s.titulo, marginBottom: 2 }}>{torneio.nome}</h2>
        <div style={{ fontSize: 12, color: '#7fb89a', marginBottom: 12 }}>
          {formatarData(torneio.data)} · {torneio.status === 'ativo' ? 'Em andamento' : 'Finalizado'} · não vale pontos de liga
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button style={s.btnSec} onClick={alternarStatus}>{torneio.status === 'ativo' ? '🏁 Finalizar' : '↩️ Reabrir'}</button>
          {!temPlacar && <button style={s.btnSec} onClick={refazerSorteio}>🔄 Refazer sorteio</button>}
          <button style={s.btnPerigo} onClick={excluir}>🗑️ Excluir</button>
        </div>
      </div>

      {carregando ? <p style={s.vazio}>Carregando...</p> : (
        <>
          {chaves.length > 1 && (
            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              {chaves.map(c => <button key={c} style={s.chip(c === chaveVisivel)} onClick={() => setChaveAtiva(c)}>Chave {c}</button>)}
            </div>
          )}

          <div style={s.card}>
            <h3 style={s.titulo}>🏆 Classificação do dia{chaves.length > 1 ? ` — Chave ${chaveVisivel}` : ''}</h3>
            {ranking.length === 0 ? <p style={s.vazio}>Lance os placares para ver a classificação.</p> : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ color: '#7fb89a', textAlign: 'right' }}>
                    <th style={{ textAlign: 'left', padding: '4px 0' }}>#</th>
                    <th style={{ textAlign: 'left' }}>Atleta</th><th>Pts</th><th>V</th><th>J</th><th>Saldo</th>
                  </tr>
                </thead>
                <tbody>
                  {ranking.map(j => (
                    <tr key={j.nome} style={{ borderTop: `1px solid ${borda}`, textAlign: 'right', color: '#e8f5e9' }}>
                      <td style={{ textAlign: 'left', padding: '6px 0', color: j.posicao <= 3 ? ouro : '#e8f5e9', fontWeight: 700 }}>{j.posicao}º</td>
                      <td style={{ textAlign: 'left' }}>{j.nome}</td>
                      <td style={{ fontWeight: 700, color: ouro }}>{j.pts}</td><td>{j.vitorias}</td><td>{j.jogos}</td>
                      <td>{j.saldo > 0 ? `+${j.saldo}` : j.saldo}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {rodadas.map(r => (
            <div key={r} style={s.card}>
              <h3 style={s.titulo}>Rodada {r}</h3>
              {jogosChave.filter(j => j.rodada_interna === r).map(jogo => (
                <div key={jogo.id} style={{ background: '#0f2d1e', border: `1px solid ${borda}`, borderRadius: 10, padding: 10, marginBottom: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1, fontSize: 13, color: '#e8f5e9' }}>{jogo.dupla_a_1} + {jogo.dupla_a_2}</div>
                    <input inputMode="numeric" value={valor(jogo, 'a')} onChange={e => digitar(jogo, 'a', e.target.value)} style={placarInput} />
                    <span style={{ color: '#5a8a6a' }}>x</span>
                    <input inputMode="numeric" value={valor(jogo, 'b')} onChange={e => digitar(jogo, 'b', e.target.value)} style={placarInput} />
                    <div style={{ flex: 1, fontSize: 13, color: '#e8f5e9', textAlign: 'right' }}>{jogo.dupla_b_1} + {jogo.dupla_b_2}</div>
                  </div>
                  {precisaTie(jogo) && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 8 }}>
                      <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>tie-break</span>
                      <input inputMode="numeric" value={valor(jogo, 'ta')} onChange={e => digitar(jogo, 'ta', e.target.value)} placeholder="0" style={{ ...placarInput, width: 36, fontSize: 13, padding: '4px 0' }} />
                      <span style={{ color: '#5a8a6a', fontSize: 11 }}>x</span>
                      <input inputMode="numeric" value={valor(jogo, 'tb')} onChange={e => digitar(jogo, 'tb', e.target.value)} placeholder="0" style={{ ...placarInput, width: 36, fontSize: 13, padding: '4px 0' }} />
                    </div>
                  )}
                  {edicao[jogo.id] && (
                    <button style={{ ...s.btn, width: '100%', marginTop: 8, padding: '8px 0' }} disabled={salvando === jogo.id} onClick={() => salvarPlacar(jogo)}>
                      {salvando === jogo.id ? 'Salvando...' : 'Salvar placar'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </div>
  )
}

const placarInput = { width: 44, background: '#0f2d1e', border: `2px solid ${ouro}`, borderRadius: 8, color: ouro, fontSize: 18, fontWeight: 700, textAlign: 'center', padding: '6px 0' }
