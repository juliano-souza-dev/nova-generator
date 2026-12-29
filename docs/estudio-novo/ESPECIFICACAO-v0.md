# ESPECIFICAÇÃO v0 — Estúdio novo de produção de vídeo com IA

Data: 2026-12-29 · Status: **rascunho para revisão conjunta — Juliano + Claude + Antigravity. Nenhum código do estúdio ainda.**
Origem: decisão do Juliano de criar um estúdio completamente novo, do absoluto zero, voltado para produção com IA — aprendizado de cenas, clonagem de formato, skills, Modo IA tempo real e preview inteligente — em vez de apenas enxertar o sistema Gravitu no Nova atual.

Base de evidência (o que já foi provado e esta especificação não reinventa):
- Diagnóstico de capacidades Nova+Gravitu (2026-12-29).
- Plano de integração Gravitu→Nova + mockup aprovado; Fase 1 implementada (motor + template porcentagem com preview vivo e variáveis, determinismo verificado, commit na main do Nova v0.4.31).
- Gravitu: motor determinístico `__seek(t)`, orquestrador com gates, 8 skills da casa, muse-kit com 36 modelos GLB CC0 catalogados, templates provados (porcentagem v3 aprovada, regra de três, quadro-gelo ANIM-23 publicado: JUST/STILL/RIGHT/BACK/OVER/MISS).
- Nova atual: editor de timeline, export, updater, Modo IA por comandos internos, cap de 5 projetos + fila única.

## Como revisar este documento

- **[JULIANO]** = decisão de produto dele. **[CLAUDE]** = revisão de arquitetura/engenharia. **[ANTIGRAVITY]** = revisão de implementação/ferramentas no PC dele.
- Perguntas abertas estão marcadas **❓** e reunidas na seção 14.
- Nada aqui é promessa de capacidade não provada: limites conhecidos estão na seção 13.

---

## 1. Visão e produto

Um estúdio desktop onde um **criador solo** produz vídeos educativos curtos com IA como parceira de produção — não como geradora de arquivo pronto. O criador traz a ideia, o roteiro ou um vídeo modelo; o estúdio aprende o formato, propõe, constrói a cena na frente dele, e ele aprova cada gate antes de voz, render e publicação.

Casos de uso primários (provados na prática do Juliano):
1. **Aulas de inglês** — série de palavra em contextos (ANIM-23), dueto de frases, cena explicada, shadowing/SUA VEZ.
2. **Matemática visual para concurso** — um conceito por vídeo, sem bonecos, setas guiando, passos numerados.
3. **Clonagem de formato** — vídeo modelo entra, formato é aprendido quadro a quadro, vídeo original sai no mesmo formato.
4. **Grade de volume** — meta de 6 vídeos/dia × 7 dias, com roteiros aprovados em lote antes da semana (o diagnóstico mostrou que o gargalo é aprovação+QA, não render).

Fora de escopo v1: edição de timeline genérica tipo Premiere (o Nova continua existindo para isso), fotorealismo cinematográfico, publicação automática sem aval, colaboração multiusuário.

**[JULIANO]** ❓ Nome do estúdio. Candidatos a discutir: Gravitu Studio, nome novo. O nome define repo, instalador e marca vendável — o Gravitu já é tratado como produto a desenvolver e vender.

## 2. Princípios inegociáveis

1. **Determinismo**: cena é função pura do tempo. Mesmo `t` = mesmo frame, sempre (`__seek(t)`). Sem `Math.random`, relógio ou timer dentro da cena; aleatoriedade só com PRNG semeado.
2. **Originalidade na clonagem**: aprende-se estilo, mecânica, ritmo e estrutura. Nunca personagem, texto, voz, música, logo ou marca do vídeo modelo.
3. **Gates humanos**: decupagem aprovada antes de recriar; roteiro completo aprovado antes de voz/código; QA aprovado antes de export; aval por vídeo antes de postar. IA nunca pula gate.
4. **Preview inteligente**: o criador manipula elementos direto no preview; ajuste manual vira dado (variável/keyframe) que render e IA respeitam.
5. **Skills como cidadãos de primeira classe**: registro versionado, gatilho, entradas/saídas, proibições, critério de pronto verificável, log ao vivo, artefatos clicáveis.
6. **Produção visível**: nada acontece escondido. Terminal nunca pisca; cada etapa mostra o que está fazendo, tempo e custo.
7. **Correção propaga**: corrigir roteiro corrige narração, legenda, capa e comentário. Versão errada não sobrevive.
8. **Honestidade de limite**: o que não foi provado é marcado “não confirmado”, nunca inventado — em decupagem, métrica ou capacidade.

## 3. Arquitetura proposta

**[CLAUDE]** revisar esta seção inteira; **[ANTIGRAVITY]** revisar viabilidade no PC do Juliano (1366×768, hardware modesto, Windows).

- **Desktop Tauri 2 + React + Rust** (continuidade com a experiência do Nova: instalador leve, WebView com GPU, FFmpeg gerenciado). Alternativa a justificar se rejeitada: Electron (pesado), web-only (render local e arquivos grandes sofrem), nativo puro (custo de desenvolvimento).
- **Motor de cena** em JS/TS puro rodando no WebView: runtime determinístico, camera-rig (keyframes, cortes, punch-in, shake semeado), sprite-rig 2D, loader GLB próprio, Canvas2D + Three.js. Porta do motor Gravitu atual (~1.600 linhas), não reescrita.
- **Render local**: captura determinística de frames + FFmpeg gerenciado pelo app → MP4 1080×1920/30fps (9:16 primário; 16:9 e 1:1 como formatos de projeto). Ponto sensível conhecido: frame exato do WebView2; plano B Chromium headless empacotado. Medir cedo.
- **Runtime de skills/agentes**: orquestrador escolhe skill por tarefa; cada skill executa com contrato (seção 9), emite log e artefatos, para nos gates. Agentes (Jokeborg, Claude, Antigravity) conectam como executores com papéis distintos (seção 7.6).
- **Fila e cap**: máximo 5 projetos ativos; excedente em fila única ordenável. Download/corte avulso não ocupa vaga.
- **Assets sob demanda**: muse-kit (36 GLB CC0, ~26 MB) e modelos de transcrição são pacotes opcionais baixáveis com ação explícita, fora do instalador.
- **Dados locais primeiro**: projetos em pastas versionáveis (storyboard.json + lib/ + artefatos), export na pasta definida pelo criador. Nuvem só para agentes/modelos, nunca como única cópia.

❓ **[CLAUDE]** Onde os agentes rodam: processo local chamando APIs, ponte com o Muse, ou híbrido? Impacta custo, latência do Modo IA tempo real e offline.
❓ **[ANTIGRAVITY]** Captura de frame do WebView2 no PC dele entrega 1080×1920 exato e determinístico? Testar antes da Fase 2.

## 4. O que reaproveitar do Nova — conceito sim, código talvez

| Do Nova | Decisão proposta |
|---|---|
| Modo IA por comandos internos | Reaproveitar conceito e lições (watcher, foreground, fila de ops) |
| Cap 5 + fila única | Reaproveitar regra |
| Export na pasta definida + progresso visível | Reaproveitar regra |
| Updater/instalador | Reaproveitar processo; corrigir o bug conhecido do `latest.json` 403 na raiz |
| Editor de timeline genérico | **Deixar no Nova** — estúdio novo é cena por código, não timeline |
| Transcrição local | Reaproveitar com modelo sob demanda; tiny é impreciso para fala literal |
| Bugs conhecidos (add_text com barra, export só em foreground) | Não herdar: nascer sem eles |

## 5. Módulos

### 5.1 Clonar formato — aprendizado de cenas
Arrastar vídeo ou colar link → ffprobe + contact sheets + janelas em fps nativo → decupagem com `video-frame-deconstructor`: beats quadro a quadro, 5 camadas por cena (câmera; cenário/luz; personagens/ação; overlays/legenda; áudio/ritmo), cortes distinguidos (seco, jump, punch-in, flash, wipe), style guide com hex/posições/tempos, incertezas marcadas. Artefatos: `BREAKDOWN.md`, `storyboard.js`, style guide. **Gate 1** de aval antes de recriar. Análise por trecho para vídeo longo; custo/tempo visíveis.

### 5.2 Biblioteca de formatos e model-lock
Cada formato aprendido ou criado vira item reutilizável: MODEL_LOCK (DNA de personagem, mundo/câmera, tipografia/HUD), rig mestre único `drawCharacter(ctx,t,params)`, regras do formato (safe zone, cores, proibições), exemplos aprovados. Novo episódio reusa o lock; deriva é auditada (primeiro/meio/último frame de cada cena).

### 5.3 Roteiro
Tema solto → 3 propostas A/B/C (hook, beats, paleta, áudio). Roteiro completo em tela — falas, animações, tipo de animação — nunca só resumo. **Gate 2** antes de voz/código. Roteiros em lote para grade semanal, com capa, legenda de postagem e primeiro comentário aprovados junto.

### 5.4 Storyboard
Cenas com início/fim exatos, capítulos clicáveis, legendas sincronizadas `[{start,end,text,emphasis}]`, variáveis declaradas por manifesto. Storyboard é a fonte única: preview, render, QA e Modo IA leem o mesmo dado.

### 5.5 Preview inteligente editável
Selecionar/arrastar/redimensionar/girar elemento no preview; posição vira variável/keyframe no `t` atual com interpolação; âncoras e safe zone com snap e aviso; colisão/sobreposição sinalizada ao vivo; setas/legendas acompanham; undo/redo; travar; grade/guias; ajuste fino por teclado e campos X/Y/escala/rotação. IA continua a partir do ajuste manual, sem desfazer.

### 5.6 Modo IA tempo real — agentes
Chat/comandos dentro do estúdio; agente cria/edita cena, variáveis e storyboard ao vivo, preview reagindo via `__seek(t)`. Criador pausa, corrige, aprova/reabre gate, desfaz etapa. Papéis propostos:
- **Jokeborg**: produção diária, roteiros, QA, publicação assistida.
- **Claude**: arquitetura, revisão de especificação e código, skills complexas.
- **Antigravity**: execução local no PC (build, ferramentas, testes na máquina real).
❓ **[JULIANO/CLAUDE]** Quem pode aprovar gate em nome de quem? Proposta: só o Juliano aprova gate; agentes propõem.

### 5.7 Voz e legenda
Voz padrão aprovada por formato; dueto EN→PT quando o formato pede; velocidade natural, nunca acelerar para caber; pausas entre passos. Legenda grande, fora das faixas de UI do TikTok/Shorts, palavra-chave destacada, ortografia conferida por ser texto em código. Boca é visema (troca de formato), não lip sync por fonema — não vender como lip sync real. Clone de voz só com aval por vídeo + roteiro aprovado.

### 5.8 QA automático
Antes do export, sempre: auditoria de câmera (cena parada de frente reprova), sobreposição, safe zone, determinismo mesmo-`t`, contact sheet sequencial inspecionável, ffprobe do MP4 final, loudness. QA reprovado volta para a etapa dona.

### 5.9 Export e publicação
MP4 na pasta definida, progresso e cancelamento visíveis, capa no estilo do formato (texto do próprio vídeo), legenda de postagem e primeiro comentário aprovados. Postagem assistida por plataforma, conta confirmada antes, aval por vídeo. Agendamento registrado com link/status verificados depois.

### 5.10 Métricas e aprendizado
Por vídeo publicado: views, retenção, seguidores, comentários, salvamentos — ligados a formato, hook e horário. O estúdio sugere o próximo tema a partir do que funcionou (ex.: WHILE como outlier), sem prometer views/conversão. Radar de conteúdo diário alimenta candidatos; decisão continua humana.

## 6. Modelo de dados (rascunho)

- **Projeto**: id, formato, status (fila/ativo/gates/concluído), storyboard, variáveis, artefatos, histórico de gates.
- **Cena**: id, início, fim, beat, câmera (keyframes), elementos, legendas, áudio.
- **Beat**: tempo exato (frame/fps), tipo de transição, camadas.
- **Variável**: nome, tipo (número/texto/cor/posição), valor, onde aparece.
- **Keyframe**: elemento, `t`, X/Y/escala/rotação, origem (IA/manual), interpolação.
- **Formato clonado**: fonte (referência, não cópia), breakdown, style guide, MODEL_LOCK, regras, incertezas.
- **Skill run**: skill, entrada, saída, artefatos, log, custo/tempo, gate resultante.
- **Publicação**: plataforma, conta, link, horário, capa, legenda, primeiro comentário, métricas.

❓ **[CLAUDE]** Formato de persistência: JSON versionado em pasta (simples, diffável) vs SQLite (consulta) vs híbrido.

## 7. Contratos de skill

Toda skill registrada declara, nas 4 regras da casa:
1. Descrição específica com gatilho (o que faz e quando dispara).
2. Proibições explícitas.
3. Corpo enxuto; detalhe longo em `references/`.
4. Critério de pronto objetivo com verificação antes de responder.

Contrato de execução: entrada tipada → artefatos nomeados → log ao vivo → gate (aprovar/corrigir) → saída que a próxima skill consome. Skills iniciais: as 8 da casa (`gravitu_video_code`, `video-frame-deconstructor`, `video-model-lock-animator`, `video-3d-cutout`, `gravitu_hyperframes_production`, `gravitu_engine`, `gravitu_minha_cidade`, `gravitu_reference_recreate`). Skill nova entra pelo registro, sem recompilar UI. `doctor` valida registro, sincronização e regras.

## 8. Segurança e direitos autorais

- Clonagem aprende formato/estilo/mecânica; recriação sempre original (personagem, texto, voz, música, marca novos).
- Assets com licença registrada (muse-kit CC0); asset de origem incerta é sinalizado e substituível antes de postar.
- Credenciais nunca em chat/arquivo do projeto; contas confirmadas antes de agir logado; publicação só com aval e texto exato aprovado.
- Custo visível: tokens, render e downloads pesados avisados antes, com benefício esperado.

## 9. Fases — MVP até completo

| Fase | Entrega | Pronto quando |
|---|---|---|
| 0 | Especificação revisada pelos três | Decisões da seção 14 fechadas ou assumidas com dono |
| 1 | Shell do estúdio + motor + 1 template com preview vivo e variáveis | No PC do Juliano, mudar números e ver a cena reagir; seek determinístico |
| 2 | Export local MP4 com progresso | MP4 bate com o da VM (duração/resolução/áudio/frames) |
| 3 | Templates + storyboard + preview inteligente | Variante nova sem código; arrastar elemento e exportar onde soltou |
| 4 | Orquestrador, gates, fila, runtime de skills | Vídeo atravessa roteiro→QA→export só pela UI/Modo IA, com log por skill |
| 5 | Biblioteca de formatos + muse-kit + QA automático | GLB sem caixa branca; QA barra câmera parada/sobreposição plantadas |
| 6 | Clonar formato | Vídeo modelo de ~45s vira decupagem completa dentro do estúdio |
| 7 | Modo IA tempo real + recriação original | Vídeo original no formato clonado só conversando, QA verde, export na pasta |
| 8 | Grade/métricas | Semana de 6/dia com roteiros em lote e medição por formato |

Nota: as Fases 1–2 já têm prova de conceito dentro do Nova (Fase 1 feita). O estúdio novo reaproveita o aprendizado, não necessariamente o código de UI.

## 10. Riscos e limites honestos

- Render local no PC modesto: tempo só se mede na máquina; VM com GPU software leva dezenas de minutos por 60s.
- Captura de frame do WebView2 é o ponto técnico mais sensível; plano B headless é mais pesado.
- Clonagem consome tempo/tokens; leitura visual quadro a quadro não é grátis nem instantânea.
- Whisper tiny erra fala literal; modelo maior é download opcional.
- GLB sem Draco/KTX2/morph no loader próprio; só 3 dos 36 modelos têm animação embutida.
- Personagem 2D cutout: gesto contido, mão métrica, QA sequencial obrigatório (mesa v1 provou).
- Volume 42/semana não é regime demonstrado; exige lote de roteiros aprovado e QA que não vire gargalo humano.
- Três agentes revisando pode virar três opiniões sem dono: cada decisão tem um dono nomeado.

## 11. Decisões abertas

Para **Juliano**:
1. ❓ Nome do estúdio e se é produto vendável desde o início ou ferramenta pessoal primeiro.
2. ❓ Nova continua como editor de timeline em paralelo, ou o estúdio novo absorve tudo com o tempo?
3. ❓ Grade 6/dia é meta da v1 ou horizonte depois do MVP?

Para **Claude**:
4. ❓ Stack Tauri+React+Rust confirma? Onde agentes rodam e como o Modo IA tempo real mantém latência baixa?
5. ❓ Persistência JSON vs SQLite vs híbrido; versionamento de storyboard/keyframes.
6. ❓ Contrato de skill executável: processo, sandbox, limites de custo por run.

Para **Antigravity**:
7. ❓ Captura determinística de frame no WebView2 do PC; FFmpeg e ferramentas locais já instalados reaproveitáveis.
8. ❓ Build/instalador/updater sem herdar o bug do `latest.json`; assinatura e SmartScreen.
9. ❓ O que do ambiente local atual (HyperFrames, Whisper, Blender) entra como ferramenta do estúdio.

Para os três:
10. ❓ Custo/tokens por vídeo clonado e por vídeo de template — teto aceitável e como mostrar antes de rodar.
