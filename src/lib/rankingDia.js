// Classificação "do dia" de uma chave — mesma conta de pontos de uma rodada normal
// da liga (calcularRankingLocal em Admin.jsx): vitória vale 15 + saldo de games,
// derrota vale os games conquistados. Desempate: pontos -> saldo de games ->
// confronto direto -> saldo do tiebreak. Usada pelos torneios recreativos, que não
// gravam pontuação de liga — só mostram essa classificação.
//
// `jogos`: linhas com dupla_a_1/dupla_a_2/dupla_b_1/dupla_b_2 (nomes), placar_a,
// placar_b e, opcionalmente, tie_a/tie_b. Jogos sem placar são ignorados.
export function calcularRankingDia(jogos) {
  const stats = {}
  const confrontos = {}
  const add = (nome) => {
    if (nome && !stats[nome]) { stats[nome] = { nome, pts: 0, vitorias: 0, jogos: 0, saldo: 0, saldoTie: 0 }; confrontos[nome] = {} }
  }

  for (const jogo of jogos) {
    if (jogo.placar_a === null || jogo.placar_a === undefined || jogo.placar_b === null || jogo.placar_b === undefined) continue
    const { dupla_a_1, dupla_a_2, dupla_b_1, dupla_b_2, placar_a, placar_b, tie_a, tie_b } = jogo
    ;[dupla_a_1, dupla_a_2, dupla_b_1, dupla_b_2].forEach(add)
    const A = [dupla_a_1, dupla_a_2].filter(Boolean)
    const B = [dupla_b_1, dupla_b_2].filter(Boolean)
    const venceuA = placar_a > placar_b
    const saldo = Math.abs(placar_a - placar_b)
    const vencedores = venceuA ? A : B
    const perdedores = venceuA ? B : A

    vencedores.forEach(n => { stats[n].pts += 15 + saldo; stats[n].vitorias += 1; stats[n].saldo += saldo })
    perdedores.forEach(n => { stats[n].pts += venceuA ? placar_b : placar_a; stats[n].saldo -= saldo })
    A.concat(B).forEach(n => { stats[n].jogos += 1 })

    if (tie_a != null && tie_b != null) {
      const saldoTie = tie_a - tie_b
      A.forEach(n => { stats[n].saldoTie += saldoTie })
      B.forEach(n => { stats[n].saldoTie -= saldoTie })
    }
    A.forEach(a => B.forEach(b => {
      if (venceuA) confrontos[a][b] = (confrontos[a][b] || 0) + 1
      else confrontos[b][a] = (confrontos[b][a] || 0) + 1
    }))
  }

  const lista = Object.values(stats)
  lista.sort((a, b) => {
    if (b.pts !== a.pts) return b.pts - a.pts
    if (b.saldo !== a.saldo) return b.saldo - a.saldo
    const confronto = (confrontos[b.nome]?.[a.nome] || 0) - (confrontos[a.nome]?.[b.nome] || 0)
    if (confronto !== 0) return confronto
    return (b.saldoTie || 0) - (a.saldoTie || 0)
  })
  lista.forEach((j, i) => { j.posicao = i + 1 })
  return lista
}
