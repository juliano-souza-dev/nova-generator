# ANIM-04 — Tente Falar

## O que é
Desafio em PT, pausa para tentar, resposta EN com pronúncia como se lê.

## Uso ideal
Participação ativa.

## Estrutura obrigatória
1. Pergunta PT
2. contagem/pausa
3. resposta EN
4. pronúncia
5. repetição

## Sincronia
Resposta nunca antes da pausa terminar. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Tipografia grande, timer, destaque fonético. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-06` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: não cria personagem automaticamente; usar apply_rig quando a cena pedir.
- Depth em imagem única: não automático neste modo.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=anim-04.

## QA antes de entregar
Pausa real, pronúncia conferida por ouvido. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
