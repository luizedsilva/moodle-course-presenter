# Moodle Course Presenter

Aplicação local que apresenta visualmente um curso Moodle e grava a navegação em MP4, com narração sincronizada, legendas e realce das seções e atividades.

## O que faz

- **Interface desktop** para configurar, selecionar o conteúdo, revisar o roteiro e acompanhar a gravação ao vivo.
- Abre o Chrome com um perfil separado e persistente; o login no Moodle é manual (nenhuma senha é armazenada).
- **Inspeciona o curso**: seções, resumos e atividades (tipo, nome, descrição e link), salvos em `curso-inspecionado.json`. Funciona também com formatos que mostram cada seção em página própria, como **Tiles** e "uma seção por página".
- **Gera o roteiro automaticamente** a partir da inspeção, com narração em português para cada seção e atividade escolhida.
- Permite **selecionar seções e atividades** e definir como cada atividade aparece: citada na cena da seção, em cena própria ou com a página aberta.
- **Sincroniza cada cena com a narração**: as falas são geradas antes da gravação (Edge TTS) e cada cena dura o tempo da sua fala.
- **Mixa a narração no MP4**, cada fala no instante exato da sua cena.
- **Legendas**: exibidas na imagem, salvas em `.srt` e incluídas como faixa de legenda no MP4.
- **Realce visual**: destaca a seção e, em sequência, cada atividade citada, escurecendo o restante da página.
- Exibe uma faixa com o título de cada cena.

## Requisitos

- Node.js 20 ou superior.
- Google Chrome ou Chromium.
- FFmpeg (inclui o `ffprobe`) no PATH.
- `edge-tts` para a narração (opcional; sem ele o vídeo sai sem áudio, mas com legendas).
- Conexão com a internet durante a geração das narrações (o Edge TTS é um serviço on-line).

### Ubuntu

```bash
sudo apt update
sudo apt install -y ffmpeg
```

Instale o Node.js 20+ pela distribuição ou por um gerenciador de versões.

O Ubuntu recente bloqueia `pip install --user` no Python do sistema. Instale o `edge-tts` com o `pipx`:

```bash
sudo apt install -y pipx
pipx install edge-tts
pipx ensurepath
```

Ou, sem `pipx`, em um ambiente virtual próprio com um link no PATH:

```bash
python3 -m venv ~/.local/share/edge-tts-venv
~/.local/share/edge-tts-venv/bin/pip install edge-tts
mkdir -p ~/.local/bin
ln -sf ~/.local/share/edge-tts-venv/bin/edge-tts ~/.local/bin/edge-tts
```

Confira com `edge-tts --version`.

## Instalação

```bash
npm install
```

## Uso pela interface desktop (recomendado)

```bash
npm run ui
```

A interface abre em uma janela própria do Chrome. Fechar a janela encerra o programa. Use `npm run ui -- --no-window` para apenas mostrar o endereço e abri-lo em outro navegador.

1. **Configuração**: informe a URL do curso, revise o caminho do Chrome, a voz e as opções de legenda e realce. Clique em *Salvar configuração* (cria o `config.json`).
2. **Curso e seleção**: clique em *Inspecionar curso*. Na janela do Chrome que abrir, faça login e deixe a página do curso aberta; depois clique em *Já fiz login — continuar*. Marque as seções que entram no vídeo e escolha o modo de cada atividade:
   - **Citar na seção**: mencionada na narração da seção e realçada durante essa cena;
   - **Cena própria**: cena separada, com a atividade realçada na página do curso;
   - **Abrir página**: cena separada que abre a página da atividade. Disponível só para tipos que não baixam arquivos, não saem do Moodle e não iniciam tentativas (página, livro, fórum, tarefa, questionário etc.);
   - **Ignorar**.

   Seções e atividades ocultas para estudantes, rótulos de texto e bancos de questões começam desmarcados. As escolhas são salvas em `selecao.json`. Clique em *Gerar roteiro*.
3. **Roteiro**: revise e edite títulos e narrações, reordene, remova ou adicione cenas e clique em *Salvar roteiro*. A duração estimada é atualizada conforme o texto.
4. **Gravação**: clique em *Iniciar gravação*. As narrações são geradas primeiro; em seguida o Chrome abre. Confirme o login em *Já fiz login — continuar*. A janela do Chrome então fecha e a gravação continua num Chrome sem janela, com a sessão do login. Assim, minimizar ou cobrir janelas não afeta o vídeo. A prévia, a cena atual e o registro aparecem em tempo real. Ao final, o vídeo pode ser assistido na própria interface.

## Uso pelo terminal

```bash
cp config.example.json config.json   # edite courseUrl e demais opções
npm run inspect                      # gera curso-inspecionado.json
npm run roteiro                      # gera roteiro.json (usa selecao.json, se existir)
npm start                            # grava o vídeo
```

`npm run roteiro` não sobrescreve um `roteiro.json` existente; use `npm run roteiro -- --force` para substituí-lo. Em `npm run inspect` e `npm start`, faça login na janela do Chrome e pressione ENTER no terminal. `Ctrl+C` cancela a gravação.

Também é possível indicar outros arquivos: `node src/index.js outro-config.json outro-roteiro.json`.

## Arquivos gerados

| Arquivo | Conteúdo |
| --- | --- |
| `config.json` | Configuração. |
| `curso-inspecionado.json` | Estrutura do curso detectada na inspeção. |
| `selecao.json` | Seções e atividades escolhidas. |
| `roteiro.json` | Cenas da apresentação. |
| `output/apresentacao-moodle.mp4` | Vídeo final com narração e faixa de legenda. |
| `output/apresentacao-moodle.srt` | Legendas em arquivo separado. |
| `output/cenas.json` | Início e duração de cada cena no vídeo. |
| `output/audio/` | Narrações em cache; só textos alterados são gerados de novo. |

## Configuração (`config.json`)

| Campo | Descrição |
| --- | --- |
| `courseUrl` | URL da página principal do curso. |
| `chromePath` | Caminho do Chrome (`which google-chrome` ou `which chromium`). |
| `profileDir` | Perfil do navegador usado na gravação (guarda a sessão do Moodle). |
| `outputDir` | Pasta dos arquivos gerados. |
| `recordInBackground` | Depois do login, grava num Chrome sem janela (padrão `true`). Com `false`, grava na janela visível, que não pode ser minimizada durante a gravação. |
| `viewport` | Largura e altura da janela e do vídeo. |
| `fps` | Quadros por segundo do MP4. |
| `screencastQuality` | Qualidade JPEG da captura (30–100). |
| `sceneDefaults.waitMs` | Duração mínima de uma cena sem `waitMs` próprio. |
| `sceneDefaults.leadInMs` | Pausa entre o início da cena e o início da fala. |
| `sceneDefaults.paddingMs` | Pausa após o fim da fala. |
| `tts.enabled`, `tts.voice`, `tts.rate`, `tts.pitch` | Narração: liga/desliga, voz (`edge-tts --list-voices`), velocidade (ex.: `-10%`) e tom (ex.: `+0Hz`). |
| `subtitles.enabled` | Gera legendas. |
| `subtitles.overlay` | Mostra a legenda na imagem do vídeo. |
| `subtitles.embed` | Inclui a faixa de legenda (ativável no player) no MP4. |
| `subtitles.maxChars` | Tamanho máximo de cada trecho de legenda. |
| `highlight.enabled`, `highlight.dim`, `highlight.color` | Realce de seções e atividades, escurecimento do restante da página e cor. |

Campos ausentes recebem os valores padrão, então configurações da versão anterior continuam funcionando.

## Formato do roteiro (`roteiro.json`)

`intro` e `outro` são opcionais e acontecem na página do curso; `steps` é a lista de cenas. Campos de uma cena:

| Campo | Descrição |
| --- | --- |
| `title` | Texto da faixa de título. |
| `narration` | Texto falado e usado na legenda. |
| `url` | Página da cena; se for a mesma página já aberta, ela não é recarregada. |
| `waitMs` | Duração mínima; a cena se estende até o fim da narração. |
| `scroll: "top"` ou `scrollY` | Rola para o topo ou para uma posição em pixels. |
| `scrollTo` | Seletor CSS do elemento a centralizar (ex.: `#section-2`). |
| `expand` | Seletor de uma seção recolhida a ser aberta (Moodle 4.x). |
| `highlight` | Lista de seletores ou de `{ "selector", "label" }` realçados em sequência durante a cena. |

No Moodle, as seções têm ids `#section-N` e as atividades `#module-ID` (o ID aparece no link `view.php?id=ID`). Veja `roteiro.example.json`.

### Seleção (`selecao.json`)

```json
{
  "options": { "intro": true, "outro": true, "includeSummary": true, "maxItemsPerSection": 8 },
  "sections": {
    "1": { "include": true, "activities": { "456": "mention", "457": "open", "458": "skip" } }
  }
}
```

As chaves de `sections` são os números das seções e as de `activities` são os IDs das atividades. Os modos são `mention`, `scene`, `open` e `skip`. Seções ou atividades ausentes usam o padrão: incluídas e citadas, exceto seções e atividades ocultas, rótulos de texto e bancos de questões, que são ignorados.

## Teste

```bash
npm test               # com narração (requer edge-tts e internet)
npm test -- --no-tts   # sem narração
```

O teste sobe um Moodle simulado (`test/fixtures/course.html`), executa inspeção, geração do roteiro e gravação sem janela visível, e verifica o MP4 gerado: faixas de vídeo, áudio e legenda, resolução e duração.

## Limitações

1. A inspeção usa a marcação padrão do Moodle 3.x a 5.x (formatos tópicos, semanal, Tiles e "uma seção por página"). Quando uma seção não tem atividades na página principal, a inspeção abre a página da seção para lê-las, e a cena dessa seção é gravada nessa página. Temas ou formatos muito personalizados podem exigir ajustes nos seletores em `src/inspector.js`.
2. O Chrome só envia quadros quando a tela muda; o vídeo reconstrói a linha do tempo a partir do horário de cada quadro. Em máquinas lentas, animações podem ficar menos suaves.
3. A gravação em segundo plano usa a sessão copiada da janela de login. Se o Moodle da instituição exigir algo além dos cookies, por exemplo login único com verificação do navegador, use `"recordInBackground": false` e mantenha a janela visível durante a gravação.
4. Links externos, arquivos para download, vídeos protegidos e atividades que exigem interação (como iniciar uma tentativa de questionário) não são percorridos.
5. A narração depende do serviço on-line do Edge TTS.
6. O script não envia respostas, não submete atividades e não altera o conteúdo do curso.

## Próximas etapas sugeridas

- Gravar a narração com a própria voz (importar áudios por cena) como alternativa ao TTS.
- Movimento do cursor e cliques simulados para destacar a navegação.
- Trilha sonora de fundo com redução automática de volume durante as falas.
- Empacotar a interface como aplicativo instalável.

## Segurança

- Use somente uma conta autorizada e não use o sistema em cursos sem autorização.
- O perfil do navegador (`.moodle-profile/`) mantém cookies e a sessão autenticada; mantenha-o fora de repositórios e não compartilhe essa pasta.
- Abrir a página de uma atividade (modo *Abrir página*) registra a visualização no Moodle e pode marcar a atividade como concluída para a conta usada. Prefira uma conta de demonstração.
- A interface só aceita conexões da própria máquina (`127.0.0.1`) e exige um token de acesso gerado a cada execução.

## Licença

Distribuído sob a licença MIT. Veja o arquivo [LICENSE](LICENSE).
