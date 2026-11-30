# Arquitetura do Nova Generator

## Princípios

O Nova Generator é um monólito desktop modular. A modularização organiza o código por capacidades do produto sem criar serviços distribuídos prematuramente.

1. Cada funcionalidade é dona dos próprios modelos, regras e transformações.
2. Funcionalidades consomem contratos públicos, nunca detalhes internos de outros módulos.
3. React coordena interação e estado de tela; regras determinísticas ficam fora dos componentes.
4. Comandos Tauri são adaptadores de entrada finos.
5. Serviços de aplicação orquestram casos de uso.
6. Infraestrutura implementa persistência, sistema de arquivos, processos e integrações externas.
7. Arquivos originais nunca são sobrescritos.
8. Segredos nunca entram em projetos, configurações versionadas, logs ou argumentos de processo.

## Direção das dependências

React feature UI -> serviços tipados -> comandos Tauri -> casos de uso -> domínio. Infraestrutura implementa as portas exigidas pelos casos de uso. O domínio não depende de React, Tauri, SQLite, FFmpeg ou provedores de IA.

## Módulos de produto

- projects: ciclo de vida e organização dos projetos.
- media: biblioteca, metadados e referências de mídia.
- editorial: roteiros, cues, falantes e edição.
- transcription: transcrição local e em nuvem.
- translation: tradução contextual.
- voice: narração e geração de voz.
- learning-materials: shadowing, Anki e documentos.
- export: montagem e exportação.

A estrutura será criada progressivamente. Não criaremos arquivos vazios para simular módulos implementados.

## Runtime e recursos

O Nova Generator é o único proprietário do ambiente de execução da aplicação. Modelos, ferramentas, provedores, credenciais e recursos locais são gerenciados pelo próprio aplicativo.

Responsabilidades do próprio Nova Generator:

- descobrir, instalar, atualizar e remover dependências;
- resolver caminhos de executáveis e recursos a partir de diretórios pertencentes à aplicação;
- gerenciar modelos, ambientes Python, workers, caches e bibliotecas;
- manter configurações e credenciais protegidas no backend nativo;
- instalar recursos opcionais sob demanda;
- expor ao frontend somente estados e operações por contratos tipados;
- centralizar progresso, logs, cancelamento e recuperação de operações longas.

Dependências e modelos não devem ser baixados automaticamente sem uma ação explícita do usuário ou uma política de instalação claramente apresentada pela interface. Recursos de projetos e arquivos originais devem ter ciclo de vida definido pelo módulo proprietário, sem depender de pastas ou serviços de outra aplicação.

## Contratos de projeto

O documento do projeto será versionado e independente dos detalhes de execução. Deve representar fontes, assets, cenas, cues, segmentos, configurações editoriais e referências a saídas geradas. Segredos e caminhos absolutos de máquinas não pertencem ao documento.

Mudanças incompatíveis exigem migração explícita. Nunca apagar ou reescrever mídia original durante migrações.

## Contrato editorial e provedores de IA

A tradução contextual e as predições editoriais usam o contrato versionado 1.3:

- Entrada: `nova-generator-editorial-input/1.3`.
- Saída: `nova-generator-editorial-suggestions/1.3`.
- Predições selecionáveis: `word_translations` e `semantic_units`. Unidades semânticas dependem da presença de traduções por palavra.
- A tradução via Groq mantém o contrato editorial interno 1.3. Para IA externa, o Generator exporta um único TXT enumerado (`entrada-editorial.txt`) e espera um JSON no contrato `nova-generator-external-editorial-output/1.0`.
- O TXT expõe números temporários de cues e palavras, texto EN, campos PT a preencher e até duas cues anteriores/posteriores como contexto. Não expõe UUIDs internos nem timestamps.
- O JSON externo devolve a tradução integral de cada cue, a tradução contextual de cada palavra e grupos semânticos com os números das palavras inglesas, a expressão EN e sua tradução PT.
- Na importação, o Generator valida a cobertura, restaura os IDs e timestamps originais e converte a resposta externa para o contrato editorial interno 1.3. O iHub continua recebendo o formato que já conhece.
- Unidades semânticas devem conter palavras contíguas da mesma cue, não podem se sobrepor e precisam reproduzir exatamente a sequência inglesa referenciada.
- A resposta permanece como `draft` e exige revisão humana. Não gerar marcação pedagógica, mini-aulas, exercícios ou conteúdo Anki nesta etapa.
- O resultado editorial é salvo separadamente das traduções de linha, com revisão incremental e hash da entrada para invalidar predições desatualizadas.

O contrato é a fonte das instruções e do formato de resposta, não o provedor. Trocar Groq por IA externa não altera o contrato.

## Vozes e síntese

Perfis de voz, vozes clonadas ou desenhadas, modelos de síntese e áudios gerados pertencem ao Nova Generator. O catálogo de vozes deve ser persistido pela própria aplicação e disponibilizado às áreas que precisem sintetizar áudio, sem acoplamento a projetos específicos.

A síntese deve usar o mecanismo e os recursos instalados no ambiente do Nova Generator. A indisponibilidade de um modelo ou perfil deve ser comunicada explicitamente; não deve haver fallback silencioso para outra voz ou modelo.

## Regra de modularização

Extrações estruturais não devem alterar comportamento. Mudanças funcionais e refatorações devem ser separadas sempre que possível. Cada módulo precisa de responsabilidade clara, API pública pequena e testes próximos às regras que possui.
