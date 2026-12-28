// Área de Animação do Nova (27/12/2026): catálogo único dos modos
// ANIM + técnicas. UI, editor e Modo IA leem daqui; specs individuais
// em docs/animacoes/<id>.md. Aplicar configura o motor existente
// (preset 2.5D + onsets + rig/depth/CenaLab quando o modo pede).
import preview0 from "./previews/anim-01.svg";
import preview1 from "./previews/anim-02.svg";
import preview2 from "./previews/anim-03.svg";
import preview3 from "./previews/anim-04.svg";
import preview4 from "./previews/anim-05.svg";
import preview5 from "./previews/anim-06.svg";
import preview6 from "./previews/anim-07.svg";
import preview7 from "./previews/anim-08.svg";
import preview8 from "./previews/anim-09.svg";
import preview9 from "./previews/anim-10.svg";
import preview10 from "./previews/anim-11.svg";
import preview11 from "./previews/anim-08b.svg";
import preview12 from "./previews/anim-12.svg";
import preview13 from "./previews/anim-13.svg";
import preview14 from "./previews/anim-14.svg";
import preview15 from "./previews/anim-15.svg";
import preview16 from "./previews/anim-16.svg";
import preview17 from "./previews/anim-17.svg";
import preview18 from "./previews/anim-18.svg";
import preview19 from "./previews/anim-19.svg";
import preview20 from "./previews/tecnica-depth.svg";
import preview21 from "./previews/tecnica-lora.svg";
import preview22 from "./previews/tecnica-caju.svg";
import preview23 from "./previews/anim-20.svg";

export type AnimationPresetId = "anim-01" | "anim-06" | "anim-07" | "anim-08" | "anim-09";
export interface AnimationMode {
  id: string; code: string; name: string; category: string;
  description: string; use: string; structure: string[];
  sync: string; visual: string; qa: string; accent: string; preview: string;
  engine: { preset: AnimationPresetId; rigAction: string | null; depth: boolean; cenalab: boolean; syncOnsets: boolean };
}
export const ANIMATION_MODES: AnimationMode[] = [
  {
    "id": "anim-01",
    "code": "ANIM-01",
    "name": "Pausa do Guia",
    "category": "Situations",
    "description": "Diálogo desenhado, personagem trava, guia pausa e cards empilham, retomada com sucesso.",
    "use": "Série Situations e inglês de sobrevivência.",
    "structure": [
      "Diálogo EN",
      "trava",
      "pausa guiada",
      "cards EN+PT",
      "retomada",
      "celebração"
    ],
    "sync": "Balão com a fala; card só quando a expressão é falada.",
    "visual": "Cenário desenhado, balões, cards brancos esquerda, profundidade correta.",
    "qa": "Atendente atrás do balcão, boca/mãos/pose, cards no onset.",
    "engine": {
      "preset": "anim-01",
      "rigAction": "falar",
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#ffb703",
    "preview": preview0
  },
  {
    "id": "anim-02",
    "code": "ANIM-02",
    "name": "Cena Explicada",
    "category": "iHub",
    "description": "Cena de filme/série com expressão destacada, explicação PT e outro contexto.",
    "use": "Learning Moments.",
    "structure": [
      "Cena",
      "expressão destacada",
      "significado",
      "connected speech",
      "novo contexto"
    ],
    "sync": "Legenda karaoke por palavra; explicação após trecho.",
    "visual": "Cena grande, EN+PT, alvo laranja, ilustração do significado.",
    "qa": "Um speaker por cue, sem repetir linha da cena no exemplo.",
    "engine": {
      "preset": "anim-07",
      "rigAction": null,
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#ff7a1a",
    "preview": preview1
  },
  {
    "id": "anim-03",
    "code": "ANIM-03",
    "name": "Expressão em Contextos",
    "category": "iHub",
    "description": "Uma expressão ouvida várias vezes em contextos e vozes, loop curto.",
    "use": "Vitrine rápida e replay.",
    "structure": [
      "Hook",
      "contexto 1",
      "contexto 2",
      "contexto 3",
      "loop"
    ],
    "sync": "Card fixo; troca de cena no onset de cada fala.",
    "visual": "Card EN+PT fixo, cenas curtas variadas.",
    "qa": "Contextos realmente diferentes e áudio limpo.",
    "engine": {
      "preset": "anim-06",
      "rigAction": null,
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#65d6c0",
    "preview": preview2
  },
  {
    "id": "anim-04",
    "code": "ANIM-04",
    "name": "Tente Falar",
    "category": "iHub",
    "description": "Desafio em PT, pausa para tentar, resposta EN com pronúncia como se lê.",
    "use": "Participação ativa.",
    "structure": [
      "Pergunta PT",
      "contagem/pausa",
      "resposta EN",
      "pronúncia",
      "repetição"
    ],
    "sync": "Resposta nunca antes da pausa terminar.",
    "visual": "Tipografia grande, timer, destaque fonético.",
    "qa": "Pausa real, pronúncia conferida por ouvido.",
    "engine": {
      "preset": "anim-06",
      "rigAction": null,
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#ff5da2",
    "preview": preview3
  },
  {
    "id": "anim-05",
    "code": "ANIM-05",
    "name": "História Escolha",
    "category": "História",
    "description": "Storytime animada EN com escolha, twist e cliffhanger.",
    "use": "Retenção e série.",
    "structure": [
      "Gancho",
      "escolha",
      "consequência",
      "twist",
      "cliffhanger"
    ],
    "sync": "Legenda palavra a palavra; escolha no beat narrado.",
    "visual": "Cenas numeradas, personagem consistente, câmera viva.",
    "qa": "Continuidade, cliffhanger legível, sem texto morto.",
    "engine": {
      "preset": "anim-08",
      "rigAction": "andar",
      "depth": false,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#f6c453",
    "preview": preview4
  },
  {
    "id": "anim-06",
    "code": "ANIM-06",
    "name": "Motion da Palavra",
    "category": "Motion",
    "description": "Tipografia animada sincronizada palavra a palavra com desenhos do significado.",
    "use": "Explicação rápida sem cena.",
    "structure": [
      "Palavra",
      "significado",
      "exemplo",
      "fecho"
    ],
    "sync": "Cada palavra entra no onset exato.",
    "visual": "Fundo vivo, alvo destacado, desenho sem fundo.",
    "qa": "Texto fora de doodles e safe area.",
    "engine": {
      "preset": "anim-06",
      "rigAction": null,
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#a98bed",
    "preview": preview5
  },
  {
    "id": "anim-07",
    "code": "ANIM-07",
    "name": "Narração Manda",
    "category": "Motion",
    "description": "Voz primeiro: cada elemento entra quando a narração o cita.",
    "use": "Tutorial animado e padrão de sincronia.",
    "structure": [
      "Narração",
      "elemento citado",
      "card",
      "progresso",
      "fecho"
    ],
    "sync": "Onset medido da fala real, nunca adiantar resposta.",
    "visual": "Legenda curta, palavra-chave colorida, progresso visível.",
    "qa": "Tabela fala x visual e frames de troca.",
    "engine": {
      "preset": "anim-07",
      "rigAction": "falar",
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#37c8ff",
    "preview": preview6
  },
  {
    "id": "anim-08",
    "code": "ANIM-08",
    "name": "3D Cena a Cena",
    "category": "3D",
    "description": "Cenas 3D numeradas independentes, personagem consistente e câmera viva.",
    "use": "Impacto visual e série especial.",
    "structure": [
      "Storyboard",
      "cena 1",
      "cena 2",
      "cena 3",
      "QA por cena"
    ],
    "sync": "Corte e objeto-herói no onset da frase.",
    "visual": "3D estilizado, profundidade, luz e câmera em movimento.",
    "qa": "Refazer só cena ruim; consistência do personagem.",
    "engine": {
      "preset": "anim-08",
      "rigAction": "andar",
      "depth": false,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#fca311",
    "preview": preview7
  },
  {
    "id": "anim-09",
    "code": "ANIM-09",
    "name": "E Se Narrado",
    "category": "História",
    "description": "Hipótese com perigo concreto, números-objeto, falso fim e reviravolta.",
    "use": "What-if e retenção.",
    "structure": [
      "E se?",
      "causa",
      "números",
      "pergunta",
      "falso fim",
      "twist"
    ],
    "sync": "Contadores e objetos nos números falados.",
    "visual": "Escala exagerada, contadores, câmera subindo.",
    "qa": "Números conferidos e twist plantado.",
    "engine": {
      "preset": "anim-09",
      "rigAction": null,
      "depth": true,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#ffd166",
    "preview": preview8
  },
  {
    "id": "anim-10",
    "code": "ANIM-10",
    "name": "Arsenal de Skills",
    "category": "Tutorial",
    "description": "Ferramentas por blocos do pipeline, um item por frase.",
    "use": "Tutorial-lista e organização.",
    "structure": [
      "Bloco",
      "skill",
      "prova",
      "check",
      "próximo bloco"
    ],
    "sync": "Item acende quando citado.",
    "visual": "Grade de ferramentas, checks, ícones grandes.",
    "qa": "Repo/skill verificado antes de recomendar.",
    "engine": {
      "preset": "anim-07",
      "rigAction": null,
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#7ee787",
    "preview": preview9
  },
  {
    "id": "anim-11",
    "code": "ANIM-11",
    "name": "Mundo por Comando",
    "category": "3D",
    "description": "Personagem 2D em mundo 3D vivo que muda por comando na fala.",
    "use": "Demonstração meta e peça especial.",
    "structure": [
      "Mundo",
      "comando",
      "mudança",
      "reação",
      "novo comando"
    ],
    "sync": "Mudança no onset do comando.",
    "visual": "2D chapado em cenário 3D, luz/clima/câmera vivos.",
    "qa": "Personagem integrado, não flutuando.",
    "engine": {
      "preset": "anim-08",
      "rigAction": "comemorar",
      "depth": true,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#ffd166",
    "preview": preview10
  },
  {
    "id": "anim-08b",
    "code": "ANIM-08B",
    "name": "Tema Vira Short",
    "category": "História",
    "description": "Tema vira fatos verificados, roteiro, voz, storyboard e QA quadro a quadro.",
    "use": "História curiosa animada.",
    "structure": [
      "Tema",
      "fatos",
      "roteiro",
      "voz",
      "storyboard",
      "QA"
    ],
    "sync": "Card de fato no onset da fala.",
    "visual": "Personagem flat em cenário 2.5D/3D.",
    "qa": "Fatos com fonte e frames conferidos.",
    "engine": {
      "preset": "anim-08",
      "rigAction": "falar",
      "depth": true,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#ef233c",
    "preview": preview11
  },
  {
    "id": "anim-12",
    "code": "ANIM-12",
    "name": "Mascote Apresentador",
    "category": "Mascote",
    "description": "Mascote apresenta a si e demonstra o próprio pipeline.",
    "use": "Canal sem rosto e bastidores.",
    "structure": [
      "Prova",
      "promessa",
      "poses",
      "abas",
      "objeções",
      "CTA"
    ],
    "sync": "Interface acende/riscada na frase citada.",
    "visual": "Palco escuro, mascote grande, UI como cenário.",
    "qa": "Sem promessa de renda; gestos contidos.",
    "engine": {
      "preset": "anim-07",
      "rigAction": "acenar",
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#ffcf56",
    "preview": preview12
  },
  {
    "id": "anim-13",
    "code": "ANIM-13",
    "name": "Produto Animado",
    "category": "Afiliado",
    "description": "Dor, virada, mecanismo, benefícios, preço em etiqueta e CTA.",
    "use": "Shopee/TikTok Shop e iHub.",
    "structure": [
      "Dor",
      "solução",
      "mecanismo",
      "benefícios",
      "preço",
      "CTA"
    ],
    "sync": "Preço só quando valor é falado.",
    "visual": "Produto herói, depth em foto, contadores-objeto.",
    "qa": "Preço/especificação reais verificados.",
    "engine": {
      "preset": "anim-07",
      "rigAction": null,
      "depth": true,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#ff9f1c",
    "preview": preview13
  },
  {
    "id": "anim-14",
    "code": "ANIM-14",
    "name": "Conto Sombrio 3D",
    "category": "História",
    "description": "Conto narrado 1ª pessoa em 3D low-poly, regra única e reviravolta.",
    "use": "Canal dark longo e listening.",
    "structure": [
      "Regra",
      "apego",
      "dúvida",
      "crise",
      "falsa vitória",
      "twist"
    ],
    "sync": "Gesto decisivo no onset exato.",
    "visual": "Bloquinhos, paleta por ato, escala/crowd.",
    "qa": "Sem legenda quando formato pede; twist relê dom.",
    "engine": {
      "preset": "anim-08",
      "rigAction": null,
      "depth": false,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#8ecae6",
    "preview": preview14
  },
  {
    "id": "anim-15",
    "code": "ANIM-15",
    "name": "Cantiga Animada",
    "category": "Infantil",
    "description": "Letra vira cena plano a plano com tempos medidos no áudio.",
    "use": "Cantiga e nursery rhyme.",
    "structure": [
      "Verso",
      "cena",
      "ação no beat",
      "cena-ponte",
      "fecho"
    ],
    "sync": "Impacto e gesto no beat/verso.",
    "visual": "Cena 1 referência de consistência, coreografia anatômica.",
    "qa": "Um oponente por vez, continuidade.",
    "engine": {
      "preset": "anim-07",
      "rigAction": "pular",
      "depth": false,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#ffd60a",
    "preview": preview15
  },
  {
    "id": "anim-16",
    "code": "ANIM-16",
    "name": "Piloto Infantil",
    "category": "Infantil",
    "description": "Piloto curto sem rosto: personagem, problema e final; ficha trava identidade.",
    "use": "Bento e Lila e historinha iHub.",
    "structure": [
      "Ficha",
      "problema",
      "tentativas",
      "final"
    ],
    "sync": "Troca de cenário no comando/fala.",
    "visual": "Personagens consistentes, cenário simples e legível.",
    "qa": "História distinta por episódio, sem template morto.",
    "engine": {
      "preset": "anim-07",
      "rigAction": "andar",
      "depth": false,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#ffea00",
    "preview": preview16
  },
  {
    "id": "anim-17",
    "code": "ANIM-17",
    "name": "Duelo Versus Blockbuster",
    "category": "História",
    "description": "Dois ícones, poderes opostos, escalada, derrota legível e objeto-motivo.",
    "use": "Série versus e canal dark.",
    "structure": [
      "Pergunta",
      "encarada",
      "escalada",
      "clímax",
      "fecho quieto"
    ],
    "sync": "Golpe e virada nos beats da narração.",
    "visual": "Escala blockbuster, elementos opostos, objeto plantado.",
    "qa": "Design próprio, sem copiar ícone protegido.",
    "engine": {
      "preset": "anim-08",
      "rigAction": "comemorar",
      "depth": true,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#00bbf9",
    "preview": preview17
  },
  {
    "id": "anim-18",
    "code": "ANIM-18",
    "name": "Esquete da Virada",
    "category": "Humor",
    "description": "Dois personagens por celular, provocação e punchline que devolve a metáfora.",
    "use": "Esquete curta e expressão iHub.",
    "structure": [
      "Pergunta",
      "resposta",
      "provocação",
      "ponte",
      "punchline",
      "reação"
    ],
    "sync": "Reação corporal no onset da punchline.",
    "visual": "Cenários próprios, celular, animal coadjuvante.",
    "qa": "Piada/personagens originais, reação legível.",
    "engine": {
      "preset": "anim-01",
      "rigAction": "comemorar",
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#ffe6a7",
    "preview": preview18
  },
  {
    "id": "anim-19",
    "code": "ANIM-19",
    "name": "Mundo Editável",
    "category": "3D",
    "description": "Parâmetros globais mudam por fala; trocar uma palavra troca objeto-herói.",
    "use": "Bastidor Nova/CenaLab e vocabulário.",
    "structure": [
      "Hora",
      "estação",
      "tamanho",
      "gravidade",
      "troca de palavra"
    ],
    "sync": "Parâmetro muda no onset citado.",
    "visual": "Código visível como prova, mundo vivo, checklist.",
    "qa": "Sem isca de comentário; mudança legível.",
    "engine": {
      "preset": "anim-08",
      "rigAction": "falar",
      "depth": true,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#e0e1dd",
    "preview": preview19
  },
  {
    "id": "anim-20",
    "code": "ANIM-20",
    "name": "História da Regra Absurda",
    "category": "História",
    "description": "Uma regra absurda declarada no início move a história: teste, exploração, escalada e brecha no fecho.",
    "use": "Canal dark, storytime e série com regra nova por episódio.",
    "structure": [
      "Regra absurda",
      "primeiro teste",
      "exploração",
      "escalada",
      "falsa saída",
      "twist que relê a regra"
    ],
    "sync": "Placa da regra e cada consequência no onset da frase que as dispara.",
    "visual": "Placa da regra como objeto-herói recorrente, paleta aperta na escalada.",
    "qa": "Uma regra só do início ao fim; twist plantado; história original.",
    "engine": {
      "preset": "anim-09",
      "rigAction": "falar",
      "depth": false,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#fb5607",
    "preview": preview23
  },
  {
    "id": "tecnica-depth",
    "code": "TÉCNICA",
    "name": "Depth Map 2.5D",
    "category": "Técnica",
    "description": "Imagem única ganha profundidade por mapa manual e shader preview=export.",
    "use": "Foto de produto e cenário.",
    "structure": [
      "Imagem",
      "mapa",
      "intensidade",
      "câmera",
      "QA"
    ],
    "sync": "Início pode alinhar ao onset da fala.",
    "visual": "Branco perto, preto longe, zoom de segurança.",
    "qa": "Sem halo/borda vazia; texto fora do displacement.",
    "engine": {
      "preset": "anim-07",
      "rigAction": null,
      "depth": true,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#90e0ef",
    "preview": preview20
  },
  {
    "id": "tecnica-lora",
    "code": "TÉCNICA",
    "name": "LoRA de Estilo",
    "category": "Técnica",
    "description": "Arquivo de ajuste ensina estilo/personagem consistente ao modelo base.",
    "use": "Fichas, poses e expressões.",
    "structure": [
      "Dataset 20–40",
      "captions trigger",
      "treino",
      "teste",
      "biblioteca"
    ],
    "sync": "Não anima: alimenta assets do rig.",
    "visual": "Mesmo traço em poses/expressões; cenário separado.",
    "qa": "Custo/GPU antes de instalar; overfit conferido.",
    "engine": {
      "preset": "anim-07",
      "rigAction": "falar",
      "depth": false,
      "cenalab": false,
      "syncOnsets": true
    },
    "accent": "#9f86c0",
    "preview": preview21
  },
  {
    "id": "tecnica-caju",
    "code": "TÉCNICA",
    "name": "Caju Anima Engine",
    "category": "Técnica",
    "description": "Código dono da história; IA só restyle fotográfico mantendo composição.",
    "use": "Personagem 2D em mundo cinematográfico.",
    "structure": [
      "Roteiro",
      "vídeo puro",
      "quadros-chave",
      "restyle",
      "animação",
      "QA"
    ],
    "sync": "Timeline trava pose/câmera/timing antes do restyle.",
    "visual": "2D chapado, fundo fotográfico, partículas, bloom, câmera fechada.",
    "qa": "Comparar puro x restyle x referência; transparência de método.",
    "engine": {
      "preset": "anim-08",
      "rigAction": "falar",
      "depth": true,
      "cenalab": true,
      "syncOnsets": true
    },
    "accent": "#ffb703",
    "preview": preview22
  }
];
export const animationModeById = (id: unknown) =>
  ANIMATION_MODES.find(m => m.id === id || m.code.toLowerCase() === String(id).toLowerCase()) ?? null;
export const animationStorageKey = (projectId: string) => `nova:animation-mode:${projectId}`;
