// Chaveamentos fixos do sorteio (8, 12 e 16 jogadores) e o gerador que embaralha os
// jogadores nos slots. Usado pelo fechamento de lista da liga (Admin.jsx) e pelos
// torneios recreativos (AdminRecreativo.jsx) — o mesmo formato nos dois.

// Estrutura fixa do chaveamento (índices 0-11 = slots J1-J12)
// Formato por rodada: [a1, a2, b1, b2] = dupla(a1,a2) x dupla(b1,b2)
export const ESTRUTURA_CHAVE = [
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
export const ESTRUTURA_CHAVE_8 = [
  [[7,0,  1,6], [2,5,  3,4]],
  [[7,1,  4,5], [2,0,  3,6]],
  [[7,2,  4,0], [3,1,  5,6]],
  [[7,3,  6,0], [4,2,  5,1]],
];

// Estrutura fixa para 16 jogadores — sem repetir parceiro nem adversário
export const ESTRUTURA_CHAVE_16 = [
  // Rodada 1
  [[0,1,2,3], [4,5,6,7], [8,9,10,11], [12,13,14,15]],
  // Rodada 2
  [[0,4,8,12], [1,5,9,13], [2,6,10,14], [3,7,11,15]],
  // Rodada 3
  [[0,5,10,15], [1,4,11,14], [2,7,8,13], [3,6,9,12]],
  // Rodada 4
  [[0,6,11,13], [1,7,10,12], [2,4,9,15], [3,5,8,14]],
];

export function gerarSorteio(jogadores) {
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
