# ANIM-20 — História da Regra Absurda

## O que é
História curta movida por uma única regra absurda, declarada logo no
início ("nunca pisque", "toda vez que ele mente, um sino toca"). O
protagonista testa a regra, tenta tirar vantagem dela, a consequência
escala e o fecho revela uma brecha ou relê a regra por outro ângulo.
A graça e a tensão vêm da lógica interna da regra, não de susto solto.

## Uso ideal
Canal dark, storytime animada, listening e série de histórias curtas
com a mesma fórmula e regra nova por episódio.

## Estrutura obrigatória
1. Regra absurda declarada nos primeiros segundos, em placa/card legível
2. Primeiro teste: consequência pequena e clara da regra
3. Exploração: protagonista tenta usar a regra a seu favor
4. Escalada: a consequência cresce e cobra preço
5. Brecha ou falsa saída: parece resolvido, mas a regra continua valendo
6. Twist final que relê a regra (a brecha era parte dela, ou o preço
   era outro) e fecho que pode ligar no próximo episódio

## Sincronia
A placa da regra entra no onset em que ela é falada; cada consequência
acontece no onset da frase que a dispara, nunca antes. Roteiro aprovado
antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da
fala correspondente.

## Direção de arte
Placa/card da regra como objeto-herói recorrente, sempre no mesmo lugar
e formato para o espectador reconhecer a fórmula. Personagem com boca
falando, mãos/braços, olhos, cabeça e pose por troca de assets; gesto
contido e natural, sem imagem estática tremendo. Paleta muda na
escalada (a cena "aperta" conforme o preço sobe). Texto dentro da safe
area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-09` (escalada, escala exagerada e
  reviravolta, como no E Se Narrado).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `falar`, refinável por
  cues/apply_rig (reação, comemorar e andar entram por cue).
- Depth em imagem única: não automático neste modo.
- CenaLab: projeto/planos podem ser criados e virar cartões na timeline.
- Modo IA: apply_animation_mode com mode=anim-20.

## QA antes de entregar
Uma regra só, enunciada igual do início ao fim; toda consequência
decorre dela (sem regra nova inventada no meio); twist plantado antes
do fecho, não tirado da cartola; história e regra originais, sem copiar
conto, vídeo ou personagem conhecido. Conferir frames nas trocas,
fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig quando
aplicável; não inventa roteiro, regra, voz, assets finais nem publica.
A regra de cada episódio e as cenas/arte específicas continuam
exigindo produção e aprovação do Juliano.
