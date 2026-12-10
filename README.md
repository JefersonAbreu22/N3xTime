# N3xTime

O N3xTime é uma plataforma SaaS multitenant para gestão de ponto, pessoas e rotinas de RH. O sistema reúne marcação por reconhecimento facial ou PIN, ponto remoto, hierarquia de líderes, solicitações, relatórios, fechamento mensal e administração de várias empresas em uma única aplicação.

## Principais recursos

- controle de entrada, almoço, retorno e saída;
- quiosque por empresa com identificação facial ou PIN;
- ponto remoto com localização, raio permitido e evidência fotográfica;
- cadastro de colaboradores, jornadas, departamentos e feriados;
- hierarquia de líderes por setor e permissões granulares;
- solicitações de ajuste, abono, declaração de comparecimento por intervalo de horas, folga e férias com fluxo de aprovação;
- radar operacional do RH com atrasos, ausência de ponto e situações justificadas do dia;
- Hub de vínculos e afastamentos com bloqueio por empresa, retorno automático e auditoria;
- banco de horas, espelho de ponto, indicadores e fechamento mensal;
- histórico biométrico, auditoria e acompanhamento de falhas de e-mail;
- painel Super Admin para criar e editar empresas, gerenciar administradores, suspender, acessar, importar e exportar tenants;
- uma conta global pode possuir vínculo com mais de uma empresa.

## Perfis de acesso

| Perfil | Escopo |
|---|---|
| Super Admin | Administra a plataforma e as empresas, com acesso auditado aos tenants. |
| Administrador | Configura a própria empresa e gerencia pessoas, ponto, relatórios e permissões. |
| Líder | Acessa somente setores e ações liberados pela hierarquia configurada. |
| Colaborador | Consulta o próprio ponto e cria as próprias solicitações. |
| Quiosque | Registra ponto dos colaboradores da empresa vinculada à chave do terminal. |

Os dados operacionais possuem `company_id` e são filtrados pelo tenant presente na sessão. O cliente não escolhe livremente esse identificador.

## Entrada de uma empresa

O cadastro da empresa cria somente o tenant, o perfil e o quiosque. O administrador não é criado automaticamente, evitando que uma importação com substituição apague uma credencial recém-cadastrada.

O fluxo recomendado no painel Super Admin é:

1. cadastrar a empresa;
2. importar o dump, caso exista;
3. conferir os administradores trazidos pelo dump;
4. cadastrar um administrador no painel somente quando o dump não possuir um usuário válido.

Enquanto não houver administrador ativo, o acesso operacional à empresa permanece indisponível para o Super Admin.

## Arquitetura

```text
N3xTime
├── apps/
│   ├── api/       API HTTP, regras de negócio, autenticação e jobs
│   └── web/       aplicação React e servidor estático/proxy de produção
├── packages/
│   └── database/  schema e migrations do Prisma
├── docs/           operação, multitenancy e prontidão de produção
└── ecosystem.config.cjs  processos PM2 da API e do frontend
```

| Camada | Tecnologias |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query e Zustand |
| Backend | Node.js, Express, TypeScript, Sequelize e JWT |
| Banco | MySQL 8; Prisma Migrate para evolução estrutural |
| Biometria | face-api.js com modelos servidos pelo frontend |
| Produção | PM2, servidor web Node e proxy reverso Apache/Nginx |

A API é publicada sob `/api`. Em produção, o servidor web entrega a SPA e encaminha `/api` e `/uploads` para o processo da API.

## Requisitos

- Node.js 22;
- pnpm 11.24.0;
- MySQL 8 ou MariaDB compatível;
- Docker, opcional, para o banco local.

## Desenvolvimento local

1. Instale as dependências:

   ```bash
   corepack enable
   corepack prepare pnpm@11.24.0 --activate
   pnpm install --frozen-lockfile
   ```

2. Crie as configurações locais:

   ```powershell
   Copy-Item apps/api/.env.local.example apps/api/.env
   Copy-Item apps/web/.env.example apps/web/.env
   ```

   Para executar o Vite separado da API, configure em `apps/web/.env`:

   ```env
   VITE_API_BASE_URL=http://localhost:4989/api
   ```

3. Inicie o MySQL local e aplique as migrations:

   ```bash
   pnpm db:local:up
   pnpm db:migrate:deploy
   ```

4. Preencha as variáveis `ADMIN_*`, `COMPANY_*` e `KIOSK_ACCESS_KEY` se precisar criar a empresa inicial. Em seguida:

   ```bash
   pnpm --filter @n3xtime/api seed:admin
   pnpm admin:create
   ```

   `pnpm admin:create` abre um fluxo interativo para cadastrar o Super Admin da plataforma.

5. Inicie frontend e API:

   ```bash
   pnpm dev
   ```

Por padrão, o frontend Vite usa `http://localhost:5173` e a API usa a porta definida em `apps/api/.env` (`4989` no exemplo local).

## Variáveis importantes

As referências completas ficam em [apps/api/.env.example](apps/api/.env.example) e [apps/api/.env.local.example](apps/api/.env.local.example).

| Variável | Finalidade |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_NAME` | Conexão com o banco principal. |
| `DB_USER`, `DB_PASS` | Credenciais usadas pela aplicação. |
| `DB_TRANSFER_*` | Banco isolado de staging para importação de tenants. |
| `JWT_SECRET` | Assinatura das sessões; mínimo de 32 caracteres. |
| `APP_PUBLIC_URL` | URL pública usada em links como redefinição de senha. |
| `SMTP_*` | Envio de e-mails transacionais. |
| `DISABLE_TIME_RECORD_EMAIL` | Use `false` para enviar comprovantes de ponto; quando `true`, cada tentativa bloqueada aparece em Falhas de e-mail. |
| `DISABLE_DAILY_ATTENDANCE_EMAIL` | Padrão `false`. Envia o ponto diário de cada equipe ao e-mail do líder às 22h30 (`America/Sao_Paulo`), com tabela e XLSX. Exige a migration `20261210120000_daily_attendance_emails`. |
| `KIOSK_ACCESS_KEY` | Chave de bootstrap do quiosque da empresa inicial. |
| `VITE_API_BASE_URL` | Endereço da API usado pelo frontend em desenvolvimento. |

Os relatórios diários respeitam a hierarquia e a permissão `view_time_records`, incluindo colaboradores sem marcações. O agendador roda na API persistente; se ela voltar após as 22h30, recupera o envio do mesmo dia. Falhas têm até três tentativas automáticas, com intervalo de dez minutos. O painel **Falhas de e-mail** também mostra esses relatórios e permite repetir falhas; resultados SMTP incertos exigem confirmação para evitar duplicidade. Não é necessário alterar o SMTP existente.

Nunca versione arquivos `.env`, dumps de banco, uploads ou credenciais.

## Comandos úteis

| Comando | Ação |
|---|---|
| `pnpm dev` | Inicia API e frontend em desenvolvimento. |
| `pnpm build:api` | Compila a API. |
| `pnpm build:web` | Gera o frontend de produção. |
| `pnpm typecheck` | Valida os tipos do frontend. |
| `pnpm lint` | Executa o ESLint. |
| `pnpm check:encoding` | Verifica UTF-8, BOM e sequências conhecidas de mojibake. |
| `pnpm db:validate` | Valida o schema Prisma. |
| `pnpm db:migrate:deploy` | Aplica migrations pendentes. |
| `pnpm db:migrate:status` | Exibe o estado das migrations. |
| `pnpm test:multitenancy` | Executa os testes de isolamento entre empresas. |
| `pnpm test:payroll-absences` | Testa cálculo, autorização e operações de quitação de faltas sem usar o banco. |
| `pnpm test:payroll-absences:database` | Verifica quitações nas empresas ativas com dados fictícios e reversão obrigatória da transação. |
| `pnpm preflight` | Valida banco, builds e tipos antes do deploy. |

## Encoding dos arquivos

Todo arquivo de texto deve ser salvo em **UTF-8 sem BOM**. O repositório inclui `.editorconfig` para orientar o editor e `pnpm check:encoding` para bloquear BOM, UTF-8 inválido e padrões comuns de texto recodificado.

Ao encontrar texto quebrado, corrija a string original; não aplique conversão em massa sem antes verificar os bytes, pois o terminal do Windows também pode exibir UTF-8 correto de forma incorreta dependendo da página de código.

## Produção

O [ecosystem.config.cjs](ecosystem.config.cjs) mantém dois processos:

- `n3xtimemulti-api`: API em `127.0.0.1:4989`;
- `n3xtimemulti-web`: frontend em `0.0.0.0:4979`, com proxy interno para a API.

Fluxo resumido de atualização:

```bash
pnpm install --frozen-lockfile
pnpm check:encoding
pnpm preflight
pnpm db:migrate:deploy
pm2 restart ecosystem.config.cjs --update-env
```

Antes de migrations, mantenha backup do banco, dos uploads e das configurações. Consulte [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) para o checklist completo e [docs/MULTITENANCY_SCOPE.md](docs/MULTITENANCY_SCOPE.md) para os detalhes de isolamento.

## Quitação de faltas descontadas em folha

Em **Relatórios > Fechamento**, selecione o colaborador e o período da falta. A seção **Quitação de faltas sem justificativa** permite ao administrador registrar as horas efetivamente descontadas, a competência da folha e a referência do desconto. A baixa pode ser parcial, e o histórico permite estorno com motivo.

Apenas faltas integrais sem justificativa, em dias já encerrados, aceitam novos lançamentos. A falta e a carga original permanecem no espelho; o saldo pendente considera as horas quitadas. Fechamentos anteriores preservam os valores registrados na época. As operações são isoladas por empresa, auditadas e protegidas contra repetição da mesma requisição e baixa acima do déficit do dia.

A implantação requer a migration `20261016120000_payroll_absence_settlements`, aplicada com `pnpm db:migrate:deploy` antes de iniciar a nova API. Os testes de banco e concorrência fazem parte de `pnpm test:multitenancy`, que exige permissão para criar e remover um banco terminado em `_test`.

## Análises de ponto

A tela **Análises** oferece panorama do período, mapa diário da equipe e comparação do banco de horas. Os indicadores de jornadas completas usam somente dias encerrados com jornada prevista, excluindo feriados remunerados e ausências autorizadas integrais. Sem dias elegíveis, o setor aparece como “Sem base”. A análise individual abre em um painel lateral e permite ir ao espelho com colaborador e período já selecionados. Execute `pnpm test:analytics` para validar classificação dos dias, quitações, períodos em São Paulo e exportação CSV.

## Jornada remota

Em **Jornada remota > Regras da empresa**, o administrador pode ativar o acompanhamento para novas jornadas iniciadas pelo ponto remoto. Por padrão, o recurso permanece desativado. Novas jornadas têm confirmações sem teto de quantidade, a cada 120 minutos de trabalho por padrão, com janela de resposta de 20 minutos e retenção de 180 dias. Intervalo, prazo e retenção são configuráveis; o campo de máximo por jornada foi removido. A geração é progressiva: horários alcançados e apenas a próxima confirmação, até a saída, com pausa no almoço. Jornadas já abertas preservam seu limite anterior e não recebem cobranças retroativas. A coluna antiga permanece para compatibilidade do histórico, usando zero nas novas jornadas para indicar confirmação contínua; esta mudança não exige migration.

O padrão de detalhamento pode abranger todos os colaboradores com ponto remoto ou apenas os selecionados. Em **Colaboradores > Editar > Ponto Remoto e GPS > Detalhamento do trabalho remoto**, escolha `Seguir regra da empresa`, `Exigir detalhamento` ou `Dispensar detalhamento`. A regra individual não ativa uma empresa desabilitada nem libera ponto remoto. Alterações de exigência preservam jornadas já abertas e não criam acompanhamento retroativo para entradas anteriores à mudança. O cadastro inicial também persiste a liberação de ponto remoto e o modo de detalhamento.

Na entrada, o colaborador pode escrever o planejamento junto da foto e confirmar **Registrar entrada e planejamento**. Também pode registrar somente o ponto e preencher depois. Se o envio do planejamento falhar, a marcação permanece salva, o texto continua no formulário de recuperação e não se solicita outra batida. A tela **Minha jornada** reúne três etapas, indica a próxima pendência e oferece acesso direto ao campo correspondente.

Os lembretes na área de trabalho são autorizados por colaborador, empresa e navegador, com botão para ativar, testar e desativar. Exigem contexto seguro (HTTPS ou localhost) e suporte a Notifications/Service Worker. Funcionam enquanto o N3xTime estiver aberto, inclusive em outra aba ou minimizado; não há Web Push para navegador fechado. O Windows pode silenciar os avisos pelo modo Não Perturbe. As mensagens não expõem textos das atividades. O clique abre a data e a etapa pendente, validando o escopo da sessão atual. A empresa pode desligar os avisos ou definir repetição de 5 a 60 minutos (padrão 10), com limite de 3 envios por pendência e prevenção de duplicação entre abas. O almoço interrompe os lembretes. As preferências de lembretes seguem a configuração atual; as janelas da jornada permanecem preservadas.

A evolução requer também a migration `20261021001000_remote_work_preferences`. A rotina de testes `test:remote-work` inclui herança e exceções individuais, prioridades dos lembretes, cadência, isolamento por usuário/empresa, falhas de envio e clique de notificações. Os testes reais de banco cobrem cadastro/edição, ponto com dispensa, planejamento multipart e recuperação de falhas sem duplicar ponto.

O colaborador preenche o planejamento após a entrada e informa entregas, impedimentos e links de referência ao encerrar. Ambos podem ser preenchidos depois, sem bloquear o ponto. As confirmações aparecem dentro do N3xTime enquanto o sistema estiver aberto. A contagem pausa durante o almoço e dispensa confirmações ainda não alcançadas quando há saída. Uma resposta fora da janela exige contexto, preserva o horário original do servidor e fica identificada para revisão.

Planejamento, confirmações, entregas e esclarecimentos aceitam prints opcionais em PNG, JPG ou WEBP: até 5 imagens por envio, 5 MB por imagem e 30 imagens por jornada. É possível selecionar, arrastar ou colar com Ctrl+V na área de anexos, conferir a prévia e remover antes do envio. A entrada com planejamento também aceita prints; se houver falha no envio das evidências, o ponto permanece registrado e o texto e os arquivos continuam no formulário de recuperação. Nos demais formulários, declaração, histórico e anexos são salvos na mesma transação. Reenvios do mesmo print no mesmo contexto não duplicam arquivos. Respostas que vencem enquanto o colaborador preenche o formulário preservam o rascunho e os anexos para informar o contexto do atraso.

Os prints ficam no banco, vinculados à etapa da jornada e ao histórico do envio. Não são publicados em `/uploads`: a leitura exige autenticação, a empresa correta, retenção vigente e acesso à jornada (próprio colaborador, admin da empresa ou gestor responsável com `Consultar ponto`). A visualização e o download passam por essa autorização; as listagens retornam somente metadados, sem carregar os binários. Os arquivos são eliminados pela mesma retenção da jornada, sem remover o ponto. A implantação requer também a migration `20261021100000_remote_work_attachments`. Os testes reais cobrem upload multipart nas três empresas, conteúdo disfarçado, tamanho/quantidade, duplicação, leitura por perfis autorizados e retenção.

A gestão acessa apenas a empresa autenticada e, para líderes, a equipe abrangida pela permissão `view_time_records`. Solicitar esclarecimento e registrar revisão exigem `approve_requests`. O colaborador pode responder ao pedido; atualizações posteriores recolocam a jornada em conferência e mantêm o histórico. A revisão das evidências não altera marcações, saldo ou descontos, e respostas ausentes não são tratadas como prova de inatividade.

As regras são preservadas por jornada e as evidências são removidas automaticamente após o prazo de retenção definido na abertura; as marcações de ponto permanecem. Os prints são anexados manualmente pelo colaborador; não há captura automática da tela, teclado, aplicativos ou presença contínua. A implantação requer a migration `20261020223000_remote_work_evidence` antes de reiniciar a API. Execute `pnpm test:remote-work` para o cálculo das janelas e `pnpm test:remote-work:database` para a verificação real com autenticação, ponto remoto multipart, permissões, isolamento entre empresas e retenção. O teste de banco usa colaboradores fictícios e reverte todas as alterações ao final.

## Saúde da aplicação

- `GET /api/health/live`: confirma que o processo da API está ativo;
- `GET /api/health/ready`: confirma processo e conexão com o banco;
- `GET /api/health`: verificação simples de compatibilidade.

O proxy reverso deve considerar a aplicação pronta apenas quando `/api/health/ready` responder com HTTP 200.

Para verificar declarações com PDF, execute `pnpm test:declarations:database` com o banco configurado em `apps/api/.env`. O teste usa autenticação real e envio multipart em todas as empresas ativas, valida lançamento pela gestão, solicitação pelo colaborador, aprovação, leitura do PDF e isolamento entre empresas. Também verifica reversão da gravação quando o recálculo falha e remoção de anexos rejeitados. Os usuários fictícios e lançamentos ficam em uma transação revertida ao final; os anexos de teste são removidos.
