# TÉCNICA — LoRA de Estilo

## O que é
Arquivo de ajuste ensina estilo/personagem consistente ao modelo base.

## Uso ideal
Fichas, poses e expressões.

## Estrutura obrigatória
1. Dataset 20–40
2. captions trigger
3. treino
4. teste
5. biblioteca

## Sincronia
Não anima: alimenta assets do rig. Roteiro aprovado antes de qualquer voz/TTS. Elemento nunca entrega a resposta antes da fala correspondente.

## Direção de arte
Mesmo traço em poses/expressões; cenário separado. Personagem com boca falando, mãos/braços, olhos, cabeça e pose quando houver personagem; gesto contido e natural, sem imagem estática tremendo. Texto dentro da safe area e nunca sobre desenho.

## Motor no Nova
- Preset 2.5D aplicado: `anim-07` (câmera/parallax/entrada nas camadas).
- Sincronia de onsets: ligada ao aplicar.
- Rig por troca de assets: ação inicial `falar`, refinável por cues/apply_rig.
- Depth em imagem única: não automático neste modo.
- CenaLab: não exigido neste modo.
- Modo IA: apply_animation_mode com mode=tecnica-lora.

## QA antes de entregar
Custo/GPU antes de instalar; overfit conferido. Conferir frames nas trocas, fala x visual, safe area, export na pasta definida e preview = export.

## Limite honesto
Aplicar o modo configura motor, preset, sincronia e rig/depth quando aplicável; não inventa roteiro, voz, assets finais nem publica. Cenas/arte específicas continuam exigindo produção e aprovação do Juliano.
