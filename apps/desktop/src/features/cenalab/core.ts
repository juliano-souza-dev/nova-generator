// CenaLab integrado ao Nova (módulo leve, 27/12/2026): mesmo núcleo da
// ferramenta standalone — operações nomeadas do Modo IA, portões e log.
// Sem servidor separado: roda dentro do Nova, estado por projeto.
// Toda ação da interface e todo comando do Jokeborg passam por applyOp():
// operação nomeada, validada, registrada no log e reversível (snapshot).

export const ETAPAS = [
  'Roteiro', 'Estilo', 'Fichas', 'Rascunho 3D', 'Especificação',
  'Geração', 'Montagem', 'Áudio e legenda', 'Export e publicação',
];

export const FORMAS_PROXY = [
  'humanoide', 'filhote', 'torre', 'cidade', 'barco', 'muro',
  'bola', 'caixa', 'capsula', 'esfera', 'cilindro', 'morro', 'poeira',
];

const clone = (v: any): any => JSON.parse(JSON.stringify(v));
const agora = () => new Date().toISOString();
let seq = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}${(seq++).toString(36)}`;

export type CenaLabProjeto = any;
export function criarProjeto({ id, nome, frente = 'desenho', formato = '9:16', duracaoAlvo = 30 }: any = {}): CenaLabProjeto {
  if (!nome) throw new Error('criar_projeto: nome é obrigatório');
  const [w, h] = formato.split(':').map(Number);
  return {
    id: id || uid('projeto'),
    nome, frente, formato, duracaoAlvo,
    largura: w >= h ? 1920 : 1080, altura: w >= h ? 1080 : 1920,
    etapaAtual: 0,
    etapas: ETAPAS.map((nomeEtapa: string) => ({ nome: nomeEtapa, estado: 'pendente' })),
    roteiro: { texto: '', aprovado: false },
    estilo: null, // estilo.md numérico (objeto) — consultado antes de criar plano
    fichas: [],
    planos: [],
    portoes: { roteiroAprovado: false, fichasVistas: false, animaticAprovado: false, postagemOk: false },
    contagemEstrita: {},
    referencias: [], geracao: { fila: [], takes: [], cotas: {} },
    timeline: { camadas: [], clipes: [], legendas: [], elementos: [], cartoes: [], preset: null },
    audio: { perfis: [], faixas: [], alinhamentos: [] },
    exports: [], publicacao: null, organizacao: null,
    estado: 'em_producao',
    log: [],
    criadoEm: agora(),
  };
}

function exigir(cond: any, msg: string): asserts cond { if (!cond) throw new Error(msg); }
function fichaDe(p: any, id: string) { const f = p.fichas.find((x: any) => x.id === id); exigir(f, `ficha não encontrada: ${id}`); return f; }
function planoDe(p: any, id: string) { const s = p.planos.find((x: any) => x.id === id); exigir(s, `plano não encontrado: ${id}`); return s; }

function validarPlano(p: any, plano: any) {
  exigir(Number.isFinite(plano.inicio) && Number.isFinite(plano.fim) && plano.fim > plano.inicio,
    `plano ${plano.id}: fim deve ser maior que início`);
  exigir(plano.lenteMm > 0, `plano ${plano.id}: lenteMm deve ser > 0`);
  for (const e of plano.entidades || []) fichaDe(p, e.fichaId);
  // Contagem estrita: uma entidade por ficha contada, salvo permissão explícita.
  const contagem: Record<string, number> = {};
  for (const e of plano.entidades || []) contagem[e.fichaId] = (contagem[e.fichaId] || 0) + 1;
  for (const [fichaId, max] of Object.entries(p.contagemEstrita || {}) as Array<[string, number]>) {
    exigir((contagem[fichaId] || 0) <= max,
      `contagem estrita violada no plano ${plano.id}: ${fichaId} aparece ${contagem[fichaId]}x (máx ${max})`);
  }
}

export function validarProjeto(p: any) {
  const erros: string[] = [];
  const planos = [...p.planos].sort((a: any, b: any) => a.inicio - b.inicio);
  for (let i = 0; i < planos.length; i++) {
    try { validarPlano(p, planos[i]); } catch (e: any) { erros.push(e.message); }
    if (i > 0 && planos[i].inicio < planos[i - 1].fim - 1e-9) {
      erros.push(`planos ${planos[i - 1].id} e ${planos[i].id} se sobrepõem (corte seco exige fim = próximo início)`);
    }
  }
  return erros;
}

export function duracaoTotal(p: any) {
  return p.planos.reduce((m: number, s: any) => Math.max(m, s.fim), 0);
}

export function planoNoTempo(p: any, t: number) {
  return p.planos.find((s: any) => t >= s.inicio && t < s.fim)
    || (t >= duracaoTotal(p) && p.planos.length ? p.planos[p.planos.length - 1] : null);
}

const OPS: Record<string, (p: any, params: any) => any> = {
  definir_roteiro(p, { texto }) { p.roteiro.texto = texto || ''; p.roteiro.aprovado = false; p.portoes.roteiroAprovado = false; },
  aprovar_roteiro(p) {
    exigir(p.roteiro.texto.trim(), 'portão: roteiro vazio não pode ser aprovado');
    p.roteiro.aprovado = true; p.portoes.roteiroAprovado = true;
    p.etapas[0].estado = 'concluida';
  },
  definir_estilo(p, { estilo }) {
    exigir(estilo && typeof estilo === 'object', 'definir_estilo: objeto estilo é obrigatório');
    p.estilo = estilo; p.etapas[1].estado = 'concluida';
  },
  definir_contagem(p, { contagem }) { p.contagemEstrita = contagem || {}; },
  adicionar_ficha(p, { ficha }) {
    exigir(ficha?.id && ficha?.nome, 'adicionar_ficha: ficha.id e ficha.nome são obrigatórios');
    exigir(!p.fichas.some((f: any) => f.id === ficha.id), `ficha duplicada: ${ficha.id}`);
    exigir(FORMAS_PROXY.includes(ficha.forma || 'caixa'), `forma de proxy inválida: ${ficha.forma}`);
    p.fichas.push({
      tipo: 'personagem', cor: '#888888', forma: 'caixa', tamanho: [1, 1, 1],
      escala: 1, especificacao: '', promptTravado: '', negativo: '',
      checklist: [], vistas: [], ...clone(ficha),
    });
    p.portoes.fichasVistas = false;
  },
  atualizar_ficha(p, { id, campos }) { Object.assign(fichaDe(p, id), clone(campos || {})); },
  marcar_fichas_vistas(p) {
    exigir(p.fichas.length > 0, 'portão: nenhuma ficha para marcar como vista');
    p.portoes.fichasVistas = true; p.etapas[2].estado = 'concluida';
  },
  criar_plano(p, { plano }) {
    exigir(p.estilo, 'portão de estilo: consulte/defina o estilo.md antes de criar plano novo');
    exigir(plano?.id, 'criar_plano: plano.id é obrigatório');
    exigir(!p.planos.some((s: any) => s.id === plano.id), `plano duplicado: ${plano.id}`);
    const novo = {
      ordem: p.planos.length + 1, lenteMm: 35, alturaM: 1.7,
      movimento: { tipo: 'parada', de: [0, 1.7, 20], para: [0, 1.7, 20], olharPara: [0, 2, 0], tremorPx: 2 },
      quadro: '', acao: [], fimDescricao: '', luz: '', som: '', entidades: [],
      ...clone(plano),
    };
    validarPlano(p, novo);
    p.planos.push(novo);
    p.planos.sort((a: any, b: any) => a.inicio - b.inicio);
    p.planos.forEach((s: any, i: number) => { s.ordem = i + 1; });
    p.portoes.animaticAprovado = false;
  },
  atualizar_plano(p, { id, campos }) {
    const s = planoDe(p, id);
    const antes = clone(s);
    Object.assign(s, clone(campos || {}));
    try { validarPlano(p, s); } catch (e) { Object.assign(s, antes); throw e; }
    p.planos.sort((a: any, b: any) => a.inicio - b.inicio);
    p.planos.forEach((x: any, i: number) => { x.ordem = i + 1; });
  },
  definir_camera(p, { planoId, lenteMm, alturaM, movimento }) {
    const s = planoDe(p, planoId);
    if (lenteMm != null) s.lenteMm = lenteMm;
    if (alturaM != null) s.alturaM = alturaM;
    if (movimento) s.movimento = { ...s.movimento, ...clone(movimento) };
    validarPlano(p, s);
  },
  adicionar_entidade(p, { planoId, entidade }) {
    const s = planoDe(p, planoId);
    exigir(entidade?.fichaId, 'adicionar_entidade: entidade.fichaId é obrigatório');
    s.entidades.push({ pos: [0, 0, 0], rot: [0, 0, 0], escala: 1, keyframes: [], ...clone(entidade) });
    try { validarPlano(p, s); } catch (e) { s.entidades.pop(); throw e; }
  },
  definir_keyframe(p, { planoId, fichaId, keyframe }) {
    const s = planoDe(p, planoId);
    const e = s.entidades.find((x: any) => x.fichaId === fichaId);
    exigir(e, `entidade ${fichaId} não está no plano ${planoId}`);
    exigir(Number.isFinite(keyframe?.t), 'definir_keyframe: keyframe.t (segundos) é obrigatório');
    e.keyframes = e.keyframes.filter((k: any) => Math.abs(k.t - keyframe.t) > 1e-9);
    e.keyframes.push(clone(keyframe));
    e.keyframes.sort((a: any, b: any) => a.t - b.t);
  },
  remover_plano(p, { id }) { p.planos = p.planos.filter((s: any) => s.id !== id); },
  aprovar_animatic(p) {
    exigir(p.portoes.fichasVistas, 'portão: fichas precisam ser vistas antes de aprovar o animatic');
    exigir(p.planos.length > 0, 'portão: nenhum plano no animatic');
    const erros = validarProjeto(p);
    exigir(erros.length === 0, `animatic inválido: ${erros.join('; ')}`);
    p.portoes.animaticAprovado = true; p.etapas[3].estado = 'concluida';
  },
  avancar_etapa(p, { etapa }) {
    const alvo = etapa ?? p.etapaAtual + 1;
    exigir(alvo >= 0 && alvo < ETAPAS.length, `etapa inválida: ${alvo}`);
    if (alvo >= 5) exigir(p.portoes.animaticAprovado, 'portão: aprove o animatic antes da geração');
    if (alvo >= 7) exigir(p.portoes.roteiroAprovado, 'portão: roteiro aprovado antes de qualquer voz');
    p.etapaAtual = alvo;
    p.etapas.forEach((e: any, i: number) => { if (i === alvo && e.estado === 'pendente') e.estado = 'fazendo'; });
  },
  registrar_referencia(p, { referencia }) {
    exigir(referencia?.id && referencia?.nome, 'registrar_referencia: id e nome são obrigatórios');
    exigir(!p.referencias.some((r: any) => r.id === referencia.id), `referência duplicada: ${referencia.id}`);
    p.referencias.push(clone(referencia));
  },
  registrar_job_geracao(p, { job }) {
    exigir(p.portoes.animaticAprovado, 'portão: aprove o animatic antes da geração');
    exigir(job?.id && job?.planoId, 'registrar_job_geracao: id e planoId são obrigatórios');
    planoDe(p, job.planoId);
    exigir(!JSON.stringify(job).toLowerCase().includes('animatic') || job.incluirRascunho !== true,
      'regra: MP4 do rascunho nunca sobe para o modelo de vídeo');
    p.geracao.fila.push({ estado: 'pendente', progresso: 0, ...clone(job) });
    p.etapas[5].estado = 'fazendo';
  },
  atualizar_job_geracao(p, { id, campos }) {
    const job = p.geracao.fila.find((j: any) => j.id === id);
    exigir(job, `job não encontrado: ${id}`); Object.assign(job, clone(campos || {}));
  },
  registrar_take(p, { take }) {
    exigir(take?.id && take?.planoId, 'registrar_take: id e planoId são obrigatórios');
    planoDe(p, take.planoId);
    exigir(!p.geracao.takes.some((t: any) => t.id === take.id), `take duplicado: ${take.id}`);
    p.geracao.takes.push({ qa: null, escolhido: false, ...clone(take) });
  },
  registrar_qa_take(p, { takeId, qa }) {
    const take = p.geracao.takes.find((t: any) => t.id === takeId);
    exigir(take, `take não encontrado: ${takeId}`); take.qa = clone(qa);
  },
  escolher_take(p, { takeId }) {
    const take = p.geracao.takes.find((t: any) => t.id === takeId);
    exigir(take, `take não encontrado: ${takeId}`);
    exigir(take.qa?.aprovado === true, 'portão QA: take reprovado/sem QA não pode ser escolhido');
    for (const t of p.geracao.takes) if (t.planoId === take.planoId) t.escolhido = t.id === takeId;
    if (p.planos.every((s: any) => p.geracao.takes.some((t: any) => t.planoId === s.id && t.escolhido))) p.etapas[5].estado = 'concluida';
  },
  definir_timeline(p, { timeline }) {
    exigir(timeline && typeof timeline === 'object', 'definir_timeline: objeto obrigatório');
    p.timeline = { ...p.timeline, ...clone(timeline) }; p.etapas[6].estado = 'concluida';
  },
  definir_audio(p, { audio }) {
    exigir(p.portoes.roteiroAprovado, 'portão: roteiro aprovado antes de qualquer voz');
    exigir(audio && typeof audio === 'object', 'definir_audio: objeto obrigatório');
    p.audio = { ...p.audio, ...clone(audio) }; p.etapas[7].estado = 'concluida';
  },
  registrar_export(p, { exportacao }) {
    exigir(exportacao?.arquivo, 'registrar_export: arquivo é obrigatório');
    exigir(exportacao.validacao?.ok === true, 'portão: export só registra após validação aprovada');
    p.exports.push({ quando: agora(), versao: p.exports.length + 1, ...clone(exportacao) });
    p.etapas[8].estado = 'concluida';
  },
  definir_publicacao(p, { publicacao }) {
    exigir(publicacao?.conta, 'definir_publicacao: confirme a conta antes');
    p.publicacao = clone(publicacao);
  },
  definir_organizacao(p, { organizacao }) { p.organizacao = clone(organizacao || null); },
  autorizar_postagem(p, { conta } = {}) {
    exigir(conta || p.publicacao?.conta, 'portão: confirme a conta antes de autorizar postagem');
    exigir(p.exports.length > 0, 'portão: export validado antes de postar');
    p.portoes.postagemOk = true;
  },
  concluir_projeto(p) {
    exigir(p.etapas[8].estado === 'concluida' || p.portoes.animaticAprovado,
      'portão: conclua o export (ou ao menos aprove o animatic) antes de marcar concluído');
    p.estado = 'concluido';
  },
};

export const OPERACOES = Object.keys(OPS);

// Aplica uma operação do Modo IA. Retorna { projeto, resultado } sem mutar o original.
export function applyOp(projeto: any, { op, params = {}, ator = 'jokeborg' }: { op: string; params?: any; ator?: string } = {} as any) {
  exigir(OPS[op], `operação desconhecida: ${op}. Disponíveis: ${OPERACOES.join(', ')}`);
  const p = clone(projeto);
  // Migração de projetos da fase 1 para o estado completo das fases 2–6.
  p.referencias ??= []; p.geracao ??= { fila: [], takes: [], cotas: {} };
  p.timeline ??= { camadas: [], clipes: [], legendas: [], elementos: [], cartoes: [], preset: null };
  p.audio ??= { perfis: [], faixas: [], alinhamentos: [] };
  p.exports ??= []; p.publicacao ??= null; p.organizacao ??= null;
  const resultado = OPS[op](p, params) ?? { ok: true };
  p.log.push({ id: uid('op'), op, ator, quando: agora(), params: clone(params) });
  return { projeto: p, resultado };
}

// Especificação por plano para o modelo de vídeo (o MP4 do rascunho NUNCA sobe).
export function gerarEspecificacao(p: any) {
  exigir(p.portoes.animaticAprovado, 'portão: aprove o animatic antes de gerar a especificação');
  const fmt = (n: number) => Number(n).toFixed(1).replace('.', ',');
  const linhas = [
    `# Especificação — ${p.nome}`,
    '',
    `${p.planos.length} planos, ${fmt(duracaoTotal(p))} segundos, cortes secos entre os planos. Formato ${p.formato}. Nada de texto na tela.`,
    '',
    '## Referências (fichas — só identidade e materiais; nunca mostrar ficha/painel/fundo de estúdio)',
    ...p.fichas.map((f: any, i: number) => `- Imagem ${i + 1}: ${f.nome} (${f.tipo})${f.especificacao ? ` — ${f.especificacao}` : ''}`),
    '',
  ];
  if (p.estilo) {
    linhas.push('## Estilo (estilo.md — valores numéricos)', '');
    for (const [k, v] of Object.entries(p.estilo)) linhas.push(`- ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
    linhas.push('');
  }
  const contagem = Object.entries(p.contagemEstrita || {});
  if (contagem.length) {
    linhas.push('## Contagem estrita', '',
      contagem.map(([id, max]) => `${max}× ${fichaDe(p, id).nome}`).join(' · ') + '. Cinco dedos em cada mão. Nenhuma outra criatura.', '');
  }
  for (const s of [...p.planos].sort((a: any, b: any) => a.inicio - b.inicio)) {
    linhas.push(`## Plano ${s.ordem}, de ${fmt(s.inicio)} a ${fmt(s.fim)} s`, '');
    linhas.push(`- Câmera: ${s.lenteMm} mm, altura ${fmt(s.alturaM)} m, movimento: ${s.movimento?.tipo || 'parada'}${s.movimento?.descricao ? ` — ${s.movimento.descricao}` : ''}. Tremor de mão pequeno, nunca zoom digital.`);
    if (s.quadro) linhas.push(`- Quadro: ${s.quadro}`);
    for (const a of s.acao || []) linhas.push(`- Ação (${fmt(a.t)} s): ${a.descricao}`);
    if (s.fimDescricao) linhas.push(`- Fim: ${s.fimDescricao}`);
    if (s.luz) linhas.push(`- Luz: ${s.luz}`);
    if (s.som) linhas.push(`- Som: ${s.som}`);
    linhas.push('');
  }
  linhas.push('Sem música, sem narração e sem diálogo, salvo indicação contrária no plano. Nenhum texto na tela.');
  return linhas.join('\n');
}

// Demo leve (gigante/filhote) para provar o módulo dentro do Nova.
export function projetoDemoCenaLab(): CenaLabProjeto {
  let p = criarProjeto({ id: 'cenalab-demo', nome: 'O gigante e o filhote', formato: '16:9', duracaoAlvo: 30 });
  const run = (op: string, params: any = {}) => { p = applyOp(p, { op, params, ator: 'jokeborg' }).projeto; };
  run('definir_roteiro', { texto: 'Gigante atravessa a cidade para alcançar o filhote na torre.' });
  run('aprovar_roteiro');
  run('definir_estilo', { estilo: { fonte: 'demo', paleta: ['#F07818', '#D92323', '#1769D6', '#8B939C'] } });
  run('adicionar_ficha', { ficha: { id: 'gigante', nome: 'Gigante', forma: 'humanoide', cor: '#F07818' } });
  run('adicionar_ficha', { ficha: { id: 'filhote', nome: 'Filhote', forma: 'filhote', cor: '#1769D6' } });
  run('adicionar_ficha', { ficha: { id: 'torre', nome: 'Torre', forma: 'torre', cor: '#D92323' } });
  run('definir_contagem', { contagem: { gigante: 1, filhote: 1, torre: 1 } });
  run('marcar_fichas_vistas');
  const planos: Array<[string, number, number, number, string]> = [
    ['p1', 0, 4, 24, 'push-in'], ['p2', 4, 8, 35, 'travelling'], ['p3', 8, 12, 50, 'parada'],
    ['p4', 12, 16, 28, 'travelling'], ['p5', 16, 20, 65, 'tilt'], ['p6', 20, 24, 35, 'orbita'],
    ['p7', 24, 27, 24, 'push-in'], ['p8', 27, 30, 21, 'pull-back'],
  ];
  for (const [id, inicio, fim, lenteMm, tipo] of planos) {
    run('criar_plano', { plano: { id, inicio, fim, lenteMm, movimento: { tipo }, entidades: [{ fichaId: 'gigante' }, { fichaId: 'filhote' }, { fichaId: 'torre' }] } });
  }
  run('aprovar_animatic');
  run('avancar_etapa', { etapa: 4 });
  return p;
}
